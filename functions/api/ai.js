/**
 * Cloudflare Pages Function — POST /api/ai
 *
 * Server-side proxy for Groq (primary) and OpenRouter (fallback on 429).
 * Required environment variables in Cloudflare Pages project settings (or .dev.vars locally):
 *   GROQ_API_KEY       → gsk_...
 *   OPENROUTER_API_KEY → sk-or-v1-... (optional fallback)
 *
 * Body (JSON):
 *   { task: 'extract_prospects', text: '...' }
 *   { task: 'generate_draft', prospect: { ... } }
 */

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = 'llama-3.3-70b-versatile';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_MODEL = 'meta-llama/llama-3.3-70b-instruct';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const SYSTEM_PROMPT = `Eres un asistente experto en extracción de datos de ventas B2B. Tu objetivo es leer reportes en texto extraído de PDFs generados por IA, e identificar TODOS los prospectos que cumplan con la estructura requerida. 
Devuelve EXCLUSIVAMENTE un objeto JSON válido. El JSON debe contener una única clave raíz llamada "prospectos" que sea un arreglo de los prospectos encontrados. No incluyas explicaciones, saludos ni formato Markdown adicional (como \`\`\`json). SOLO la respuesta JSON pura.

Ejemplo de salida esperada:
{
  "prospectos": [
    {
      "company": "Empresa X",
      ...
    }
  ]
}

Cada prospecto dentro del arreglo "prospectos" debe tener esta estructura exacta:
{
  "company": "Nombre de la empresa",
  "industry": "Industria a la que pertenece",
  "score": Número entero entre 0 y 100,
  "priority": "Urgente, Alta, Media o Baja",
  "status": "Prospecto, Oportunidad, Propuesta o Cerrado",
  "decisionMaker": "Nombre del decisor principal",
  "role": "Cargo del decisor",
  "email": "SOLO incluye si el email aparece EXPLÍCITAMENTE en el texto. Si no está disponible, devuelve null. NUNCA construyas ni inventes emails.",
  "phone": "Teléfono del decisor o de la empresa (si está disponible)",
  "linkedin": "URL completa del perfil LinkedIn del decisor (si está disponible)",
  "companyLinkedin": "URL completa del perfil LinkedIn de la empresa (si está disponible)",
  "profileImage": "URL de la foto del decisor desde LinkedIn u otra fuente (si está disponible)",
  "trigger": "Motivo/Evento que dispara la necesidad o contacto",
  "painPoints": ["Array de strings con los puntos de dolor detectados"],
  "techStack": "Tecnologías que usan",
  "useCase": "Caso de uso que justifica contactarlos",
  "draftSubject": "Asunto de correo para el primer acercamiento explícito en el reporte (si no está explícito, devuelve null). Limpia textos basura como 'Copiar Asunto'.",
  "draftEmail": "Cuerpo exacto e íntegro del correo especificado en el reporte, capturando desde el saludo hasta la firma final sin recortarlo (si no está explícito, devuelve null). CRÍTICO: Reemplaza automáticamente los placeholders como '[Nombre Decisor]', '[Nombre]', o similares con el valor que hayas extraído para 'decisionMaker' y elimina textos como 'EMAIL DRAFT (listo para copiar y pegar)'."
}

Si falta algún dato numérico o array, invéntalo lógicamente o déjalo vacío/nulo. Para arrays como painPoints, extrae o deduce hasta 3 dolores principales. Para score y priority, genéralo basándose en qué tan buen prospecto parece. Para URLs de LinkedIn y profileImage, solo inclúyelas si están explícitamente en el reporte; si no, devuelve null. CRÍTICO: los campos email, draftSubject y draftEmail SOLO deben incluirse si aparecen escritos explícitamente en el reporte. Si no están explícitos, devuelve null — nunca los inventes, construyas ni generes automáticamente. CRÍTICO 2: Asegúrate de que draftEmail tenga a la persona de contacto en el saludo (ej: 'Hola Juan,').
`;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function buildDraftPrompt(prospect) {
  return `Genera un email de prospección frío B2B en español para:
- Empresa: ${prospect.company}
- Industria: ${prospect.industry || 'No especificada'}
- Decisor: ${prospect.decisionMaker} — ${prospect.role}
- Trigger: ${prospect.trigger || 'No especificado'}
- Pain Points: ${(Array.isArray(prospect.painPoints) ? prospect.painPoints : []).join('; ')}
- Tech Stack: ${prospect.techStack || 'No especificado'}
- Caso de uso Vox: ${prospect.useCase || 'No especificado'}

Reglas:
1. Primer párrafo: conecta con algo específico de la empresa (trigger, años en mercado, posicionamiento)
2. Segundo párrafo: identifica 1-2 pain points concretos y enlázalos con el reto de conseguir pipeline
3. Tercer párrafo: presenta Vox Media Agency con 2 beneficios concretos en bullets (• )
4. CTA: solicita 15-20 minutos esta semana o la próxima
5. Cierre: "Saludos,\nEquipo Vox Media Agency"
6. Tono: profesional, directo, sin exageraciones
7. Máximo 250 palabras en el cuerpo

Devuelve SOLO JSON válido: { "subject": "...", "body": "..." }`;
}

function normalizeProspects(parsed) {
  if (parsed?.prospectos) return parsed.prospectos;
  if (parsed?.prospects) return parsed.prospects;
  if (Array.isArray(parsed)) return parsed;

  if (parsed && typeof parsed === 'object') {
    const keys = Object.keys(parsed);
    if (keys.length === 1 && Array.isArray(parsed[keys[0]])) {
      return parsed[keys[0]];
    }
  }

  return [parsed];
}

async function callUpstreamAI({ url, key, model, messages, temperature, referer }) {
  const headers = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };

  if (url === OPENROUTER_URL) {
    headers['HTTP-Referer'] = referer;
    headers['X-Title'] = 'VoxAI Dashboard';
  }

  return fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      temperature,
      response_format: { type: 'json_object' },
    }),
  });
}

async function requestWithFallback(env, { messages, temperature, referer }) {
  const groqKey = env.GROQ_API_KEY;
  const openRouterKey = env.OPENROUTER_API_KEY;

  if (!groqKey && !openRouterKey) {
    return {
      errorResponse: jsonResponse(
        { error: 'Faltan variables de entorno GROQ_API_KEY / OPENROUTER_API_KEY en el servidor' },
        500
      ),
    };
  }

  let res = null;

  if (groqKey) {
    res = await callUpstreamAI({
      url: GROQ_URL,
      key: groqKey,
      model: GROQ_MODEL,
      messages,
      temperature,
      referer,
    });

    if (res.status === 429 && openRouterKey) {
      res = await callUpstreamAI({
        url: OPENROUTER_URL,
        key: openRouterKey,
        model: OPENROUTER_MODEL,
        messages,
        temperature,
        referer,
      });
    } else if (res.status === 429) {
      return {
        errorResponse: jsonResponse(
          { error: 'Límite de Tokens (429) de Groq alcanzado. Espera o configura OPENROUTER_API_KEY.' },
          429
        ),
      };
    }
  } else {
    res = await callUpstreamAI({
      url: OPENROUTER_URL,
      key: openRouterKey,
      model: OPENROUTER_MODEL,
      messages,
      temperature,
      referer,
    });
  }

  if (!res || !res.ok) {
    const status = res?.status || 502;
    return {
      errorResponse: jsonResponse(
        { error: `Fallo en la conexión con la IA (${status})` },
        status
      ),
    };
  }

  const data = await res.json();
  const rawContent = data?.choices?.[0]?.message?.content;

  if (typeof rawContent !== 'string') {
    return {
      errorResponse: jsonResponse({ error: 'La IA no estructuró la respuesta correctamente.' }, 502),
    };
  }

  try {
    return { parsed: JSON.parse(rawContent) };
  } catch {
    return {
      errorResponse: jsonResponse({ error: 'La IA no estructuró la respuesta correctamente.' }, 502),
    };
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse({ error: 'Cuerpo JSON inválido' }, 400);
    }

    const referer = request.headers.get('Origin') || 'https://voxai-dashboard.pages.dev';
    const task = payload?.task;

    if (task === 'extract_prospects') {
      if (typeof payload.text !== 'string' || payload.text.trim().length === 0) {
        return jsonResponse({ error: 'Falta el texto del reporte para analizar' }, 400);
      }

      const result = await requestWithFallback(env, {
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Extrae la información de prospectos del siguiente reporte:\n\n${payload.text}` },
        ],
        temperature: 0.1,
        referer,
      });

      if (result.errorResponse) return result.errorResponse;
      return jsonResponse({ ok: true, prospects: normalizeProspects(result.parsed) }, 200);
    }

    if (task === 'generate_draft') {
      const prospect = payload?.prospect;
      if (!prospect || typeof prospect !== 'object' || !prospect.company) {
        return jsonResponse({ error: 'Faltan datos del prospecto (company requerido)' }, 400);
      }

      const result = await requestWithFallback(env, {
        messages: [{ role: 'user', content: buildDraftPrompt(prospect) }],
        temperature: 0.4,
        referer,
      });

      if (result.errorResponse) return result.errorResponse;
      return jsonResponse(
        {
          ok: true,
          subject: result.parsed?.subject || '',
          body: result.parsed?.body || '',
        },
        200
      );
    }

    return jsonResponse({ error: 'Tipo de tarea IA no válido' }, 400);
  } catch (err) {
    return jsonResponse({ error: err?.message || 'Error interno en proxy IA' }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
