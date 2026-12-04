import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, {
  detectImageMime,
  readImageDimensions,
  inspectImageFile,
  readBodyLimited,
  hmacSha256,
  AnalysisGuard
} from "../src/worker.js";

function pngFixture(width = 640, height = 800) {
  const header = new Uint8Array(24);
  header.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,0x49,0x48,0x44,0x52]);
  const view = new DataView(header.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return header;
}
function jpegFixture(width = 640, height = 800) {
  return new Uint8Array([0xff,0xd8,0xff,0xc0,0x00,0x08,0x08,(height >> 8) & 0xff,height & 0xff,(width >> 8) & 0xff,width & 0xff,0x01,0xff,0xd9]);
}
function webpFixture(width = 640, height = 800) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52,0x49,0x46,0x46,22,0,0,0,0x57,0x45,0x42,0x50,0x56,0x50,0x38,0x58,10,0,0,0]);
  const w = width - 1, h = height - 1;
  bytes[24] = w & 0xff; bytes[25] = (w >> 8) & 0xff; bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff; bytes[28] = (h >> 8) & 0xff; bytes[29] = (h >> 16) & 0xff;
  return bytes;
}
function makeCtx() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...bindings) {
      if (bindings.length === 0 && query.includes(";")) {
        db.exec(query);
        return { toArray: () => [], one: () => ({}) };
      }
      const rows = db.prepare(query).all(...bindings);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error("Expected exactly one row");
          return rows[0];
        }
      };
    }
  };
  return {
    db,
    ctx: {
      storage: {
        sql,
        transactionSync: (fn) => {
          db.exec("BEGIN IMMEDIATE");
          try { const result = fn(); db.exec("COMMIT"); return result; }
          catch (error) { db.exec("ROLLBACK"); throw error; }
        }
      }
    }
  };
}

test("detects JPEG, PNG and WebP from binary signatures", () => {
  assert.equal(detectImageMime(jpegFixture()), "image/jpeg");
  assert.equal(detectImageMime(pngFixture()), "image/png");
  assert.equal(detectImageMime(webpFixture()), "image/webp");
  assert.equal(detectImageMime(new Uint8Array([0,1,2,3])), null);
});
test("reads dimensions from JPEG, PNG and WebP headers", () => {
  assert.deepEqual(readImageDimensions(jpegFixture(), "image/jpeg"), { width: 640, height: 800 });
  assert.deepEqual(readImageDimensions(pngFixture(), "image/png"), { width: 640, height: 800 });
  assert.deepEqual(readImageDimensions(webpFixture(), "image/webp"), { width: 640, height: 800 });
});
test("rejects MIME spoofing", async () => {
  const end = new Uint8Array([0,0,0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82]);
  const file = new File([pngFixture(), end], "spoof.jpg", { type: "image/jpeg" });
  assert.deepEqual(await inspectImageFile(file), { ok: false, code: "MIME_MISMATCH" });
});
test("rejects empty and oversized files", async () => {
  const empty = new File([], "empty.jpg", { type: "image/jpeg" });
  assert.deepEqual(await inspectImageFile(empty), { ok: false, code: "EMPTY_FILE" });
  assert.deepEqual(await inspectImageFile({ size: 8 * 1024 * 1024 + 1 }), { ok: false, code: "FILE_TOO_LARGE" });
});
test("rejects images below minimum dimensions and above pixel ceiling", async () => {
  const end = new Uint8Array([0,0,0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82]);
  const small = new File([pngFixture(128, 128), end], "small.png", { type: "image/png" });
  const large = new File([pngFixture(10000, 5000), end], "large.png", { type: "image/png" });
  assert.deepEqual(await inspectImageFile(small), { ok: false, code: "IMAGE_TOO_SMALL" });
  assert.deepEqual(await inspectImageFile(large), { ok: false, code: "IMAGE_TOO_LARGE" });
});
test("bounds streamed request bodies", async () => {
  const small = new Request("https://example.test", { method: "POST", body: new Uint8Array([1,2,3,4]) });
  assert.deepEqual(Array.from(await readBodyLimited(small, 4)), [1,2,3,4]);
  const large = new Request("https://example.test", { method: "POST", body: new Uint8Array([1,2,3,4,5]) });
  await assert.rejects(() => readBodyLimited(large, 4), (error) => error.code === "BODY_TOO_LARGE");
});
test("HMAC hashes IP addresses without storing the raw value", async () => {
  const first = await hmacSha256("test-secret", "203.0.113.1");
  const same = await hmacSha256("test-secret", "203.0.113.1");
  const different = await hmacSha256("test-secret", "203.0.113.2");
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, same);
  assert.notEqual(first, different);
});
test("rejects cross-origin analysis requests", async () => {
  const response = await worker.fetch(new Request("https://barberlab-kontur.artixxxxx.workers.dev/api/analyze", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "multipart/form-data; boundary=x" },
    body: "--x--"
  }), { ANALYSIS_GUARD: {}, TURNSTILE_SECRET_KEY: "secret", TURNSTILE_HOSTNAME: "barberlab-kontur.artixxxxx.workers.dev" });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "ORIGIN_NOT_ALLOWED");
});
test("fails closed when security bindings are missing", async () => {
  const form = new FormData();
  form.append("photos", new File([pngFixture(), new Uint8Array([0,0,0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82])], "face.png", { type: "image/png" }));
  form.append("cf-turnstile-response", "test-token");
  const response = await worker.fetch(new Request("https://barberlab-kontur.artixxxxx.workers.dev/api/analyze", {
    method: "POST",
    headers: { origin: "https://barberlab-kontur.artixxxxx.workers.dev", "cf-connecting-ip": "203.0.113.1" },
    body: form
  }), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "SECURITY_NOT_CONFIGURED");
});
test("enforces rate limit before parsing the submitted photos", async () => {
  const form = new FormData();
  form.append("photos", new File([pngFixture(), new Uint8Array([0,0,0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82])], "face.png", { type: "image/png" }));
  const guard = { idFromName: () => "global", get: () => ({ fetch: async () => new Response(JSON.stringify({ allowed: false, retryAfter: 300 })) }) };
  const response = await worker.fetch(new Request("https://barberlab-kontur.artixxxxx.workers.dev/api/analyze", {
    method: "POST",
    headers: { origin: "https://barberlab-kontur.artixxxxx.workers.dev", "cf-connecting-ip": "203.0.113.1" },
    body: form
  }), { ANALYSIS_GUARD: guard, TURNSTILE_SECRET_KEY: "secret", TURNSTILE_HOSTNAME: "barberlab-kontur.artixxxxx.workers.dev" });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "300");
  assert.equal((await response.json()).error, "RATE_LIMITED");
});
test("security status never exposes secrets", async () => {
  const response = await worker.fetch(new Request("https://barberlab-kontur.artixxxxx.workers.dev/api/security-status"), {
    ANALYSIS_GUARD: {}, TURNSTILE_SECRET_KEY: "never-return-this", TURNSTILE_HOSTNAME: "barberlab-kontur.artixxxxx.workers.dev"
  });
  assert.deepEqual(await response.json(), { rateGuard: true, turnstileSecret: true, turnstileHostname: true, analysis: "disabled" });
});
test("valid Turnstile and file pass security checks while AI remains disabled", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "https://challenges.cloudflare.com/turnstile/v0/siteverify");
    assert.equal(options.method, "POST");
    return new Response(JSON.stringify({ success: true, hostname: "barberlab-kontur.artixxxxx.workers.dev", action: "analyze" }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const form = new FormData();
  form.append("photos", new File([pngFixture(), new Uint8Array([0,0,0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82])], "face.png", { type: "image/png" }));
  form.append("cf-turnstile-response", "valid-test-token");
  const guard = { idFromName: () => "global", get: () => ({ fetch: async () => new Response(JSON.stringify({ allowed: true, remaining: 4 })) }) };
  const response = await worker.fetch(new Request("https://barberlab-kontur.artixxxxx.workers.dev/api/analyze", {
    method: "POST", headers: { origin: "https://barberlab-kontur.artixxxxx.workers.dev", "cf-connecting-ip": "203.0.113.1" }, body: form
  }), { ANALYSIS_GUARD: guard, TURNSTILE_SECRET_KEY: "test-secret", TURNSTILE_HOSTNAME: "barberlab-kontur.artixxxxx.workers.dev" });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "AI_NOT_IMPLEMENTED");
});
test("Durable Object guard enforces 5 requests per IP window", () => {
  const { db, ctx } = makeCtx();
  const guard = new AnalysisGuard(ctx);
  const originalNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  try {
    const key = "a".repeat(64);
    for (let i = 0; i < 5; i++) assert.equal(guard.checkRate(key).allowed, true);
    const blocked = guard.checkRate(key);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfter > 0);
  } finally { Date.now = originalNow; db.close(); }
});
test("Durable Object guard enforces a global daily quota of 20", () => {
  const { db, ctx } = makeCtx();
  const guard = new AnalysisGuard(ctx);
  try {
    for (let i = 0; i < 20; i++) assert.equal(guard.reserveDailyQuota().allowed, true);
    const blocked = guard.reserveDailyQuota();
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.used, 20);
    assert.equal(blocked.limit, 20);
  } finally { db.close(); }
});


test("adds security headers to static site responses", async () => {
  const response = await worker.fetch(new Request("https://barberlab-kontur.artixxxxx.workers.dev/"), {
    ASSETS: { fetch: async () => new Response("<html></html>", { headers: { "content-type": "text/html" } }) }
  });
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("tryon quota is six per day within shared twenty calls",()=>{
 const {db,ctx}=makeCtx();const guard=new AnalysisGuard(ctx);
 try{
  for(let i=0;i<6;i++)assert.equal(guard.reserveDailyQuota(true).allowed,true);
  const blocked=guard.reserveDailyQuota(true);assert.equal(blocked.allowed,false);assert.equal(blocked.limit,6);
  for(let i=0;i<14;i++)assert.equal(guard.reserveDailyQuota().allowed,true);
  assert.equal(guard.reserveDailyQuota().allowed,false);
  assert.equal(guard.reserveDailyQuota(true).allowed,false);
 }finally{db.close()}
});
test("disabled tryon refuses request before any inference or quota access",async()=>{
 const origin="https://barberlab-kontur.artixxxxx.workers.dev";
 const response=await worker.fetch(new Request(origin+"/api/tryon",{method:"POST",headers:{origin}}),{});
 assert.equal(response.status,503);assert.equal((await response.json()).error,"TRYON_DISABLED");
});
