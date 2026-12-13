import * as pdfjsLib from 'pdfjs-dist';

// Setting worker path to resolve properly
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.mjs`;

export const extractTextFromPdf = async (file) => {
  let pdf = null;
  try {
    const arrayBuffer = await file.arrayBuffer();
    pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    
    let fullText = '';
    
    // Loop through all pages to extract text
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map(item => item.str).join(' ');
      fullText += pageText + '\n';
    }
    
    return fullText;
  } catch (error) {
    console.error('Error extracting PDF text:', error);
    throw new Error('No se pudo leer el archivo PDF');
  } finally {
    if (pdf) {
      await pdf.destroy();
    }
  }
};

async function callAiApi(body) {
  const response = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const rawText = await response.text();
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    throw new Error(
      `El endpoint /api/ai no devolvió JSON (${response.status}). En local ejecuta Wrangler Pages Dev para habilitar Functions.`
    );
  }

  if (!response.ok) {
    throw new Error(data?.error || `Error IA (${response.status})`);
  }

  return data;
}

export const analyzeProspectsWithAI = async (text) => {
  const data = await callAiApi({ task: 'extract_prospects', text });
  return Array.isArray(data?.prospects) ? data.prospects : [];
};

export const generateProspectDraft = async (prospect) => {
  const data = await callAiApi({
    task: 'generate_draft',
    prospect: {
      company: prospect.company,
      industry: prospect.industry,
      decisionMaker: prospect.decisionMaker,
      role: prospect.role,
      trigger: prospect.trigger,
      painPoints: prospect.painPoints,
      techStack: prospect.techStack,
      useCase: prospect.useCase,
    },
  });

  return {
    subject: data?.subject || '',
    body: data?.body || '',
  };
};
