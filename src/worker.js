import { enabled, infer } from "./analysis.js";
import { tryonEnabled, catalogue, makeTryonPrompt, generateTryon } from "./tryon.js";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 5;
const MAX_TOTAL_FILE_BYTES = 20 * 1024 * 1024;
const MAX_MULTIPART_BODY_BYTES = 21 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_IMAGE_SIDE = 12_000;
const MIN_IMAGE_SIDE = 256;
const RATE_WINDOW_SECONDS = 10 * 60;
const RATE_LIMIT_PER_IP = 5;
const DAILY_ANALYSIS_LIMIT = 20;
const DAILY_TRYON_LIMIT = 6;
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  "x-content-type-options": "nosniff"
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
      return json({ status: "ok", analysis: enabled(env) ? "enabled" : "disabled", photoStorage: "disabled" });
    }

    if (url.pathname === "/api/security-status") {
      if (request.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
      return json({
        rateGuard: Boolean(env.ANALYSIS_GUARD),
        turnstileSecret: Boolean(env.TURNSTILE_SECRET_KEY),
        turnstileHostname: Boolean(env.TURNSTILE_HOSTNAME),
        analysis: enabled(env) ? "enabled" : "disabled"
      });
    }

    if (url.pathname === "/api/readiness" && request.method === "GET") {
      const checks = {
        aiBinding: typeof env.AI?.run === "function",
        quotaBinding: Boolean(env.ANALYSIS_GUARD),
        turnstileSiteKey: Boolean(env.TURNSTILE_SITE_KEY),
        turnstileSecret: Boolean(env.TURNSTILE_SECRET_KEY),
        hostnameMatches: env.TURNSTILE_HOSTNAME === url.hostname,
        analysisFlag: env.AI_ENABLED === "true",
        tryonFlag: env.TRYON_ENABLED === "true"
      };
      return json({version:"0.3.2",checks,analysis:enabled(env)&&checks.hostnameMatches,tryon:tryonEnabled(env)&&checks.hostnameMatches,probe:"configuration_only"});
    }

    if (url.pathname === "/api/config" && request.method === "GET") {
      const active=enabled(env)&&env.TURNSTILE_HOSTNAME===url.hostname;
      return json({ enabled:active, siteKey:active?env.TURNSTILE_SITE_KEY:null, tryon:active&&tryonEnabled(env), styles:catalogue() });
    }

    if (url.pathname === "/api/analyze" || url.pathname === "/api/tryon") {
      if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
      return handleAnalyze(request, env, url.pathname === "/api/tryon");
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return json({ error: "NOT_FOUND", message: "API endpoint not found." }, 404);
    }

    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
    headers.set("x-frame-options", "DENY");
    headers.set("cross-origin-opener-policy", "same-origin");
    headers.set("cross-origin-resource-policy", "same-origin");
    headers.set("strict-transport-security", "max-age=31536000");
    headers.set("content-security-policy", "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
};

async function handleAnalyze(request, env, isTryon = false) {
  const requestUrl = new URL(request.url);
  const origin = request.headers.get("origin");
  if (!isSameOrigin(origin, requestUrl.origin)) {
    return json({ error: "ORIGIN_NOT_ALLOWED", message: "Запрос должен быть отправлен с сайта БАРБЕРЛАБ КОНТУР." }, 403);
  }

  if(isTryon && !tryonEnabled(env))return json({error:"TRYON_DISABLED",message:"Виртуальная примерка пока отключена."},503);
  const contentType = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;\s*boundary=/i.test(contentType)) {
    return json({ error: "UNSUPPORTED_MEDIA_TYPE", message: "Ожидается multipart/form-data." }, 415);
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_BODY_BYTES) {
    return json({ error: "REQUEST_TOO_LARGE", message: "Общий размер фотографий не должен превышать 20 МБ." }, 413);
  }

  if (!env.ANALYSIS_GUARD || !env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_HOSTNAME) {
    return json({
      error: "SECURITY_NOT_CONFIGURED",
      message: "Защита анализа ещё не настроена. Фотоанализ временно недоступен."
    }, 503);
  }

  const ipAddress = request.headers.get("cf-connecting-ip");
  if (!ipAddress) {
    return json({ error: "CLIENT_IP_UNAVAILABLE", message: "Не удалось безопасно проверить запрос." }, 400);
  }

  try {
    const ipHash = await hmacSha256(env.TURNSTILE_SECRET_KEY, ipAddress);
    const rate = await callGuard(env, "rate", { ipHash });
    if (rate.allowed !== true) {
      return json(
        { error: "RATE_LIMITED", message: "Слишком много попыток. Попробуй немного позже." },
        429,
        { "retry-after": String(rate.retryAfter || RATE_WINDOW_SECONDS) }
      );
    }
  } catch {
    return json({ error: "SECURITY_CHECK_UNAVAILABLE", message: "Не удалось проверить лимит запросов. Попробуй позже." }, 503);
  }

  let form;
  try {
    const body = await readBodyLimited(request, MAX_MULTIPART_BODY_BYTES);
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    const boundedRequest = new Request(request.url, { method: "POST", headers, body });
    form = await boundedRequest.formData();
  } catch (error) {
    if (error?.code === "BODY_TOO_LARGE") {
      return json({ error: "REQUEST_TOO_LARGE", message: "Общий размер фотографий не должен превышать 20 МБ." }, 413);
    }
    return json({ error: "INVALID_MULTIPART", message: "Не удалось прочитать фотографии. Проверь файлы и попробуй снова." }, 400);
  }

  const token = form.get("cf-turnstile-response");
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return json({ error: "TURNSTILE_REQUIRED", message: "Пройди проверку безопасности и попробуй снова." }, 403);
  }

  const challenge = await verifyTurnstile(token, ipAddress, requestUrl.hostname, env);
  if (challenge.unavailable) {
    return json({ error: "TURNSTILE_UNAVAILABLE", message: "Проверка безопасности временно недоступна. Попробуй позже." }, 503);
  }
  if (!challenge.valid) {
    return json({ error: "TURNSTILE_INVALID", message: "Проверка безопасности не пройдена. Обнови её и попробуй снова." }, 403);
  }

  const photos = form.getAll("photos");
  if (photos.length < 1 || photos.length > MAX_IMAGES) {
    return json({ error: "INVALID_PHOTO_COUNT", message: "Загрузи от 1 до 5 фотографий." }, 400);
  }

  let totalBytes = 0;
  for (const file of photos) {
    if (!(file instanceof File)) {
      return json({ error: "INVALID_FILE", message: "Один из файлов не является фотографией." }, 400);
    }
    totalBytes += file.size;
    if (totalBytes > MAX_TOTAL_FILE_BYTES) {
      return json({ error: "REQUEST_TOO_LARGE", message: "Общий размер фотографий не должен превышать 20 МБ." }, 413);
    }
    const inspection = await inspectImageFile(file);
    if (!inspection.ok) {
      const messages = {
        EMPTY_FILE: "Один из файлов пустой или повреждён.",
        FILE_TOO_LARGE: "Каждая фотография должна быть не больше 8 МБ.",
        INVALID_IMAGE: "Файл не распознан как корректное изображение JPG, PNG или WebP.",
        MIME_MISMATCH: "Тип файла не совпадает с содержимым изображения.",
        DIMENSIONS_UNREADABLE: "Не удалось прочитать размеры изображения. Пересохрани его в JPG, PNG или WebP.",
        IMAGE_TOO_SMALL: "Для анализа выбери фотографию с разрешением не менее 256 × 256 пикселей.",
        IMAGE_TOO_LARGE: "Разрешение фотографии слишком большое. Уменьши изображение и попробуй снова."
      };
      return json({ error: inspection.code, message: messages[inspection.code] || "Не удалось проверить изображение." }, 400);
    }
  }

  if (!enabled(env)) return json({error:"AI_NOT_IMPLEMENTED",message:"Облачный анализ пока отключён."},503);
  if(form.get("consent")!=="yes")return json({error:"CONSENT_REQUIRED",message:"Подтверди согласие на облачную обработку."},403);
  if(![1,3,5].includes(photos.length)||String(photos.length)!==form.get("mode"))return json({error:"INVALID_MODE",message:"Добавь все фотографии выбранного режима."},400);
  if(isTryon){
    const hair=form.get("hair"), beard=form.get("beard");
    if(photos.length!==1)return json({error:"INVALID_PHOTO_COUNT",message:"Для примерки нужен один снимок анфас."},400);
    try{makeTryonPrompt(hair,beard)}catch{return json({error:"INVALID_STYLE",message:"Выбери причёску или бороду для изменения."},400)}
    const info=await inspectImageFile(photos[0]);
    if(!info.ok||info.mime!=="image/jpeg"||Math.max(info.width,info.height)>=512||photos[0].size>1024*1024)return json({error:"OPTIMIZATION_REQUIRED",message:"Не удалось подготовить снимок для примерки."},400);
    let quota;
    try{quota=await callGuard(env,"reserve-tryon")}catch{return json({error:"QUOTA_UNAVAILABLE",message:"Не удалось проверить дневной лимит."},503)}
    if(quota.allowed!==true)return json({error:"DAILY_LIMIT",message:"Дневной лимит примерок или общая квота исчерпаны. Попробуй завтра."},429);
    try{return json({result:await generateTryon(env.AI,photos[0],hair,beard)})}
    catch{return json({error:"TRYON_FAILED",message:"Не удалось создать примерку. Автоматический повтор отключён."},502)}
  }
  const images=[];
  for(const file of photos){
    const checked=await inspectImageFile(file);
    if(!checked.ok||checked.mime!=="image/jpeg"||file.size>1024*1024||Math.max(checked.width,checked.height)>1280)
      return json({error:"OPTIMIZATION_REQUIRED",message:"Не удалось подготовить фото. Загрузи их через интерфейс сайта."},400);
    const bytes=new Uint8Array(await file.arrayBuffer());let binary="";
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    images.push("data:image/jpeg;base64,"+btoa(binary));
  }
  let quota;
  try{quota=await reserveDailyQuota(env)}catch{return json({error:"QUOTA_UNAVAILABLE",message:"Не удалось проверить дневной лимит."},503)}
  if(quota.allowed!==true)return json({error:"DAILY_LIMIT",message:"Дневной лимит исчерпан. Попробуй завтра."},429);
  // One reservation for one inference attempt; no automatic retries or refund on failure.
  try{
    const result=await infer(env.AI,images);
    return json({result});
  }catch(error){
    const incidentId=crypto.randomUUID();
    const cause=error?.cause;
    // Keep diagnostics server-side; never log prompts, image bytes, Turnstile tokens, or IP addresses.
    console.error("ANALYSIS_FAILED",{
      incidentId,
      stage:typeof error?.stage==="string"?error.stage:"unknown",
      errorName:typeof error?.name==="string"?error.name.slice(0,80):"Error",
      errorMessage:String(error?.message||"Unknown error").slice(0,240),
      causeName:typeof cause?.name==="string"?cause.name.slice(0,80):undefined,
      causeMessage:cause?.message?String(cause.message).slice(0,240):undefined,
      imageCount:images.length
    });
    return json({error:"ANALYSIS_FAILED",message:"Не удалось получить корректный результат. Попробуй позже; автоматический повтор отключён.",incidentId},502)
  }

}

export class AnalysisGuard {
  constructor(ctx) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS rate_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ip_hash TEXT NOT NULL, created_at INTEGER NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS idx_rate_events_ip_created ON rate_events(ip_hash, created_at);" +
      "CREATE TABLE IF NOT EXISTS daily_usage (day TEXT PRIMARY KEY, used INTEGER NOT NULL);"
    );
  }

  async fetch(request) {
    if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
    const path = new URL(request.url).pathname;

    if (path === "/rate") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
      if (typeof body.ipHash !== "string" || !/^[a-f0-9]{64}$/.test(body.ipHash)) {
        return json({ error: "INVALID_KEY" }, 400);
      }
      return json(this.checkRate(body.ipHash));
    }

    if (path === "/reserve" || path === "/reserve-tryon") {
      return json(this.reserveDailyQuota(path === "/reserve-tryon"));
    }

    return json({ error: "NOT_FOUND" }, 404);
  }

  checkRate(ipHash) {
    const now = Math.floor(Date.now() / 1000);
    return this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM rate_events WHERE created_at < ?", now - RATE_WINDOW_SECONDS);
      const row = this.sql.exec(
        "SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM rate_events WHERE ip_hash = ? AND created_at > ?",
        ipHash,
        now - RATE_WINDOW_SECONDS
      ).one();
      if (row.count >= RATE_LIMIT_PER_IP) {
        return {
          allowed: false,
          retryAfter: Math.max(1, RATE_WINDOW_SECONDS - (now - row.oldest))
        };
      }
      this.sql.exec("INSERT INTO rate_events (ip_hash, created_at) VALUES (?, ?)", ipHash, now);
      return { allowed: true, remaining: RATE_LIMIT_PER_IP - row.count - 1 };
    });
  }

  reserveDailyQuota(isTryon = false) {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const retentionDay = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const resetAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM daily_usage WHERE day < ?", retentionDay);
      const row = this.sql.exec("SELECT used FROM daily_usage WHERE day = ?", day).toArray()[0];
      const used = row?.used || 0;
      if (used >= DAILY_ANALYSIS_LIMIT) {
        return { allowed: false, used, limit: DAILY_ANALYSIS_LIMIT, resetAt };
      }
      const tryonKey=day+"~tryon";
      if(isTryon){
        const usedTryon=this.sql.exec("SELECT used FROM daily_usage WHERE day = ?",tryonKey).toArray()[0]?.used||0;
        if(usedTryon>=DAILY_TRYON_LIMIT)return {allowed:false,used:usedTryon,limit:DAILY_TRYON_LIMIT,resetAt};
        this.sql.exec("INSERT INTO daily_usage (day, used) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1",tryonKey);
      }
      this.sql.exec(
        "INSERT INTO daily_usage (day, used) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1",
        day
      );
      return { allowed: true, used: used + 1, remaining: DAILY_ANALYSIS_LIMIT - used - 1, limit: DAILY_ANALYSIS_LIMIT };
    });
  }
}

export async function inspectImageFile(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size <= 0) return { ok: false, code: "EMPTY_FILE" };
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, code: "FILE_TOO_LARGE" };

  const header = new Uint8Array(await file.slice(0, Math.min(file.size, 65_536)).arrayBuffer());
  const trailer = new Uint8Array(await file.slice(Math.max(0, file.size - 12), file.size).arrayBuffer());
  const mime = detectImageMime(header);
  if (!mime) return { ok: false, code: "INVALID_IMAGE" };
  if (file.type && file.type !== mime) return { ok: false, code: "MIME_MISMATCH" };

  const dimensions = readImageDimensions(header, mime);
  if (!dimensions) return { ok: false, code: "DIMENSIONS_UNREADABLE" };
  if (dimensions.width < MIN_IMAGE_SIDE || dimensions.height < MIN_IMAGE_SIDE) {
    return { ok: false, code: "IMAGE_TOO_SMALL" };
  }
  if (dimensions.width > MAX_IMAGE_SIDE || dimensions.height > MAX_IMAGE_SIDE || dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) {
    return { ok: false, code: "IMAGE_TOO_LARGE" };
  }

  if (mime === "image/jpeg" && !(trailer.length >= 2 && trailer[trailer.length - 2] === 0xff && trailer[trailer.length - 1] === 0xd9)) {
    return { ok: false, code: "INVALID_IMAGE" };
  }
  if (mime === "image/png" && !endsWithPngIend(trailer)) return { ok: false, code: "INVALID_IMAGE" };
  if (mime === "image/webp") {
    const riffLength = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(4, true);
    if (riffLength + 8 !== file.size) return { ok: false, code: "INVALID_IMAGE" };
  }

  return { ok: true, mime, ...dimensions };
}

export function detectImageMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "image/webp";
  return null;
}

export function readImageDimensions(bytes, mime) {
  if (mime === "image/png") {
    if (bytes.length < 24 || ascii(bytes, 12, 4) !== "IHDR") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8, false) !== 13) return null;
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }

  if (mime === "image/jpeg") {
    let offset = 2;
    const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset++];
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (marker === 0xd9 || marker === 0xda) break;
      if (offset + 2 > bytes.length) break;
      const length = (bytes[offset] << 8) | bytes[offset + 1];
      if (length < 2 || offset + length > bytes.length) break;
      if (sof.has(marker) && length >= 7) {
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        return { width, height };
      }
      offset += length;
    }
    return null;
  }

  if (mime === "image/webp") {
    if (bytes.length < 30) return null;
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8X") {
      return {
        width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16),
        height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16)
      };
    }
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return {
        width: (bytes[26] | (bytes[27] << 8)) & 0x3fff,
        height: (bytes[28] | (bytes[29] << 8)) & 0x3fff
      };
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const b1 = bytes[21], b2 = bytes[22], b3 = bytes[23], b4 = bytes[24];
      return {
        width: 1 + b1 + ((b2 & 0x3f) << 8),
        height: 1 + (b2 >> 6) + (b3 << 2) + ((b4 & 0x0f) << 10)
      };
    }
  }
  return null;
}

export async function readBodyLimited(request, maxBytes = MAX_MULTIPART_BODY_BYTES) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        const error = new Error("Request body too large");
        error.code = "BODY_TOO_LARGE";
        throw error;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function hmacSha256(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(token, ipAddress, requestHostname, env) {
  const body = new URLSearchParams({
    secret: env.TURNSTILE_SECRET_KEY,
    response: token,
    remoteip: ipAddress
  });
  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(5_000)
    });
    if (!response.ok) return { valid: false, unavailable: true };
    const result = await response.json();
    const expectedHostname = String(env.TURNSTILE_HOSTNAME).toLowerCase();
    const actualHostname = String(result.hostname || "").toLowerCase();
    return {
      valid: result.success === true && actualHostname === expectedHostname && expectedHostname === requestHostname.toLowerCase() && result.action === "analyze",
      unavailable: false
    };
  } catch {
    return { valid: false, unavailable: true };
  }
}

async function reserveDailyQuota(env) {
  return callGuard(env, "reserve");
}

async function callGuard(env, action, payload = {}) {
  const id = env.ANALYSIS_GUARD.idFromName("global-analysis-guard");
  const stub = env.ANALYSIS_GUARD.get(id);
  const response = await stub.fetch("https://analysis-guard/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Analysis guard unavailable");
  return response.json();
}

function isSameOrigin(origin, expectedOrigin) {
  if (!origin) return false;
  try { return new URL(origin).origin === expectedOrigin; } catch { return false; }
}

function endsWithPngIend(bytes) {
  const marker = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
  if (bytes.length !== marker.length) return false;
  return marker.every((value, index) => bytes[index] === value);
}

function ascii(bytes, start, length) {
  let value = "";
  for (let i = start; i < start + length && i < bytes.length; i++) value += String.fromCharCode(bytes[i]);
  return value;
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}
