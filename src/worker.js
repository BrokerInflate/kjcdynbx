const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/analyze") return env.ASSETS.fetch(request);
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    // AI is intentionally disabled until a real model ID and Turnstile are configured.
    // Never accept client-provided model names or expose provider credentials.
    if (!env.AI || !env.AI_MODEL) {
      return json({
        error: "AI_NOT_CONFIGURED",
        message: "Облачный анализ ещё не подключён. Интерфейс работает в режиме предварительного просмотра."
      }, 503);
    }

    try {
      const form = await request.formData();
      const files = form.getAll("photos").filter((v) => v instanceof File);
      if (files.length < 1 || files.length > 5) return json({ error: "Загрузите от 1 до 5 фотографий." }, 400);

      for (const file of files) {
        if (!ALLOWED_TYPES.has(file.type)) return json({ error: "Поддерживаются JPG, PNG и WebP." }, 400);
        if (file.size > MAX_IMAGE_BYTES) return json({ error: "Каждое фото должно быть не больше 8 МБ." }, 400);
      }

      // TODO: Verify Turnstile token, then call the account-verified multimodal
      // Workers AI model. Images are kept in request memory only and are not persisted.
      return json({ error: "AI_NOT_CONFIGURED", message: "Модель ещё не настроена." }, 503);
    } catch {
      return json({ error: "Не удалось обработать запрос." }, 400);
    }
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}