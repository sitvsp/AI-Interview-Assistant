
// server.js - AI Interview Assistant backend

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const fs = require('fs').promises;
const path = require('path');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');
const { rateLimit } = require('express-rate-limit');

const app = express();

const PORT = process.env.PORT || 4000;
const HOST = '0.0.0.0';

const SESSIONS_FILE = path.join(__dirname, 'sessions.json');
const publicDir = path.join(__dirname, 'public');

app.use(cors());
app.use(express.json({ limit: '2mb' }));

// --------------------------------------------------
// RATE LIMITING
// --------------------------------------------------

const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        ok: false,
        error: 'Too many AI requests. Please try again later.'
    }
});

// --------------------------------------------------
// SESSION STORAGE HELPERS
// --------------------------------------------------

async function loadSessions() {
    try {
        const txt = await fs.readFile(SESSIONS_FILE, 'utf8');
        return JSON.parse(txt || '[]');
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.error('Error loading sessions:', err);
        }

        return [];
    }
}

async function saveSessions(data) {
    await fs.writeFile(
        SESSIONS_FILE,
        JSON.stringify(data, null, 2),
        'utf8'
    );
}

// --------------------------------------------------
// RESUME PARSING HELPERS
// --------------------------------------------------

function extractEmail(text) {
    const m = text.match(
        /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(?:[a-z]{2,}|[A-Z]{2,})(?=[A-Z][a-z]|[^A-Za-z]|$)/
    );

    return m ? m[0] : '';
}

function extractPhone(text) {
    const m = text.match(
        /(\+?\d{1,3}[\s-]?)?(\d{10}|\d{3}[\s-]\d{3}[\s-]\d{4})/
    );

    return m ? m[0] : '';
}

function extractName(text) {
    const lines = text
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    if (!lines.length) return '';

    if (
        /^[A-Z][a-zA-Z]+(\s+[A-Z][a-zA-Z]+)+$/.test(lines[0]) ||
        /^[A-Z\s]{4,}$/.test(lines[0])
    ) {
        return lines[0];
    }

    return lines[0];
}

// --------------------------------------------------
// UPLOAD RESUME ENDPOINT
// --------------------------------------------------

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024
    }
});

app.post('/upload-resume', upload.single('resume'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                ok: false,
                error: 'No file uploaded'
            });
        }

        const buf = req.file.buffer;
        const fn = (req.file.originalname || '').toLowerCase();

        let rawText = '';

        if (
            fn.endsWith('.pdf') ||
            req.file.mimetype === 'application/pdf'
        ) {
            const parsed = await pdfParse(buf);
            rawText = parsed.text || '';
        } else if (
            fn.endsWith('.docx') ||
            (req.file.mimetype || '').includes('word')
        ) {
            const result = await mammoth.extractRawText({
                buffer: buf
            });

            rawText = result.value || '';
        } else {
            return res.status(400).json({
                ok: false,
                error: 'Unsupported file type. Use PDF or DOCX.'
            });
        }

        const name = extractName(rawText);
        const email = extractEmail(rawText);
        const phone = extractPhone(rawText);

        return res.json({
            ok: true,
            parsed: {
                name,
                email,
                phone,
                rawText,
                filename: req.file.originalname
            }
        });

    } catch (err) {
        console.error('upload-resume error:', err);

        return res.status(500).json({
            ok: false,
            error: 'Failed to parse resume. Try another file.'
        });
    }
});

// --------------------------------------------------
// ANNOTATE QUESTIONS HELPER
// --------------------------------------------------

function annotateQuestions(aiQuestions = []) {
    const TIME_BY_DIFFICULTY = {
        easy: 20,
        medium: 60,
        hard: 120
    };

    const total = aiQuestions.length || 6;

    const assignByIndex = (i, totalCount) => {
        if (totalCount === 6) {
            if (i < 2) return 'easy';
            if (i < 4) return 'medium';
            return 'hard';
        }

        if (i < Math.ceil(totalCount / 3)) return 'easy';

        if (i < Math.ceil((2 * totalCount) / 3)) {
            return 'medium';
        }

        return 'hard';
    };

    return aiQuestions.map((q, idx) => {
        const text = (
            q.text ||
            q.question ||
            q.prompt ||
            q.content?.parts?.[0]?.text ||
            ''
        ).toString().trim();

        const rawDiff = (
            q.difficulty ||
            q.level ||
            ''
        ).toString().toLowerCase();

        let difficulty = '';

        if (
            rawDiff.includes('easy') ||
            rawDiff.startsWith('e')
        ) {
            difficulty = 'easy';
        } else if (
            rawDiff.includes('medium') ||
            rawDiff.startsWith('m')
        ) {
            difficulty = 'medium';
        } else if (
            rawDiff.includes('hard') ||
            rawDiff.startsWith('h')
        ) {
            difficulty = 'hard';
        }

        if (!difficulty) {
            difficulty = assignByIndex(idx, total);
        }

        const providedTime = parseInt(
            q.timeLimit ||
            q.time_seconds ||
            q.seconds ||
            q.time ||
            '',
            10
        );

        const timeLimit =
            Number.isFinite(providedTime) && providedTime > 0
                ? providedTime
                : TIME_BY_DIFFICULTY[difficulty];

        return {
            id: q.id || `q-${idx}`,
            text: text || `(question ${idx + 1})`,
            difficulty,
            timeLimit
        };
    });
}

// --------------------------------------------------
// GEMINI CONFIGURATION
// --------------------------------------------------

const GEMINI_KEY =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    '';

const GEMINI_MODEL_SHORT = (
    process.env.GEMINI_MODEL || 'gemini-2.5-flash'
).replace(/^models\//, '');

// --------------------------------------------------
// GEMINI STRUCTURED OUTPUT HELPER
// --------------------------------------------------

async function callGeminiContents(promptText, responseSchema) {
    if (!GEMINI_KEY) {
        throw new Error('GEMINI_API_KEY not set');
    }

    const generationConfig = {
        responseMimeType: 'application/json'
    };

    if (responseSchema) {
        generationConfig.responseSchema = responseSchema;
    }

    const payload = {
        contents: [
            {
                parts: [
                    {
                        text: String(promptText)
                    }
                ]
            }
        ],
        generationConfig
    };

    const url =
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL_SHORT)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;

    const resp = await axios.post(url, payload, {
        headers: {
            'Content-Type': 'application/json'
        },
        timeout: 20000
    });

    return resp.data;
}

// --------------------------------------------------
// GEMINI QUESTION GENERATION
// --------------------------------------------------

async function callGeminiGenerateQuestions(
    role = 'fullstack',
    resumeText = ''
) {
    if (!GEMINI_KEY) {
        throw new Error('GEMINI_API_KEY not set');
    }

    if (!resumeText.trim()) {
        throw new Error('Resume text is empty');
    }

    const prompt = `
You are a technical interviewer.

Candidate role: ${role}

Read the candidate's resume carefully:
${resumeText}

Generate exactly 6 personalized technical interview questions.

Requirements:
- 2 easy questions
- 2 medium questions
- 2 hard questions
- Questions must be based on the candidate's actual skills, projects,
  technologies and experience in the resume.
- Do not generate generic questions unrelated to the resume.
- Return the questions in easy, medium, hard order.
- Each question must have concise text and its difficulty.
`;

    const schema = {
        type: 'OBJECT',
        properties: {
            questions: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        text: {
                            type: 'STRING'
                        },
                        difficulty: {
                            type: 'STRING',
                            enum: ['easy', 'medium', 'hard']
                        }
                    },
                    required: ['text', 'difficulty']
                }
            }
        },
        required: ['questions']
    };

    const raw = await callGeminiContents(prompt, schema);

    const rawText =
        raw?.candidates?.[0]?.content?.parts
            ?.map(part => part.text || '')
            .join('') || '';

    const parsed = JSON.parse(rawText);

    if (
        !Array.isArray(parsed.questions) ||
        parsed.questions.length !== 6
    ) {
        throw new Error(
            'Gemini did not return exactly 6 questions'
        );
    }

    return parsed.questions;
}

// --------------------------------------------------
// GENERATE QUESTIONS ENDPOINT
// --------------------------------------------------

app.post('/generate-questions', aiLimiter, async (req, res) => {
    try {
        const {
            role = 'fullstack',
            resumeText = ''
        } = req.body || {};

        let aiQuestions = [];

        if (GEMINI_KEY) {
            try {
                aiQuestions = await callGeminiGenerateQuestions(
                    role,
                    resumeText
                );
            } catch (gErr) {
                console.warn(
                    'Gemini question generation failed. Using fallback:',
                    gErr?.message || gErr
                );
            }
        }

        if (!aiQuestions.length) {
            aiQuestions = [
                {
                    text: 'What is JSX and why do we use it in React?'
                },
                {
                    text: 'Explain the difference between props and state in React.'
                },
                {
                    text: 'How would you manage side-effects in a React application?'
                },
                {
                    text: 'Describe how you would design an authentication flow for a React + Node.js app.'
                },
                {
                    text: 'How would you optimize a slow React app that re-renders too often?'
                },
                {
                    text: 'Explain how you would design a scalable REST API for a job-matching platform.'
                }
            ];
        }

        const normalized = annotateQuestions(aiQuestions);

        return res.json({
            ok: true,
            questions: normalized
        });

    } catch (err) {
        console.error('/generate-questions error:', err);

        return res.status(500).json({
            ok: false,
            error: 'generate-questions failed'
        });
    }
});

// --------------------------------------------------
// NORMALIZE AI EVALUATION
// --------------------------------------------------

function normalizeAiEvaluation(parsedFromModel, questionsCount) {
    const defaultOverall = {
        score: 0,
        summary: 'No overall summary provided'
    };

    let perAnswerRaw = [];
    let overallRaw = null;

    if (Array.isArray(parsedFromModel)) {
        parsedFromModel.forEach(item => {
            if (!item || typeof item !== 'object') return;

            if (
                typeof item.index !== 'undefined' ||
                item.feedback
            ) {
                perAnswerRaw.push(item);
            } else if (
                !overallRaw &&
                item.score !== undefined
            ) {
                overallRaw = item;
            }
        });
    } else if (
        parsedFromModel &&
        typeof parsedFromModel === 'object'
    ) {
        perAnswerRaw = parsedFromModel.perAnswer || [];
        overallRaw = parsedFromModel.overall || null;
    }

    const aiMap = {};

    perAnswerRaw.forEach(item => {
        if (!item) return;

        const idx = Number(item.index);

        // Evaluation indexes are strictly zero-based.
        if (
            Number.isInteger(idx) &&
            idx >= 0 &&
            idx < questionsCount
        ) {
            aiMap[idx] = item;
        }
    });

    const perAnswer = [];

    for (let i = 0; i < questionsCount; i++) {
        const raw = aiMap[i];

        const numericScore = Number(raw?.score);

        const score = Number.isFinite(numericScore)
            ? Math.max(0, Math.min(10, numericScore))
            : 0;

        perAnswer.push({
            index: i,
            score,
            feedback: raw?.feedback || 'No feedback provided'
        });
    }

    const overallScore = Number(overallRaw?.score);

    const overall = overallRaw && typeof overallRaw === 'object'
        ? {
            score: Number.isFinite(overallScore)
                ? Math.max(0, Math.min(100, overallScore))
                : 0,
            summary: overallRaw.summary ||
                'No overall summary provided'
        }
        : defaultOverall;

    return {
        perAnswer,
        overall
    };
}

// --------------------------------------------------
// GEMINI ANSWER EVALUATION
// --------------------------------------------------

async function callGeminiEvaluate(session) {
    const {
        questions = [],
        answers = {}
    } = session;

    const prompt = `
You are a strict but fair technical interviewer.

Evaluate the candidate's answers based on:
- Correctness
- Technical depth
- Clarity
- Completeness

Return:
- One score from 0 to 10 for each answer.
- Specific feedback for each answer.
- One overall score from 0 to 100.
- A concise overall performance summary.

Use zero-based indexes in perAnswer.

Questions and answers:

${questions.map((q, i) => `
Question ${i + 1}: ${q.text}
Difficulty: ${q.difficulty || 'medium'}
Answer: ${(answers[i] && answers[i].text) || 'No answer provided'}
`).join('\n')}
`;

    const schema = {
        type: 'OBJECT',
        properties: {
            perAnswer: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        index: {
                            type: 'INTEGER'
                        },
                        score: {
                            type: 'NUMBER'
                        },
                        feedback: {
                            type: 'STRING'
                        }
                    },
                    required: [
                        'index',
                        'score',
                        'feedback'
                    ]
                }
            },
            overall: {
                type: 'OBJECT',
                properties: {
                    score: {
                        type: 'NUMBER'
                    },
                    summary: {
                        type: 'STRING'
                    }
                },
                required: [
                    'score',
                    'summary'
                ]
            }
        },
        required: [
            'perAnswer',
            'overall'
        ]
    };

    const raw = await callGeminiContents(prompt, schema);

    const rawText =
        raw?.candidates?.[0]?.content?.parts
            ?.map(part => part.text || '')
            .join('') || '';

    const parsed = JSON.parse(rawText);

    if (
        !Array.isArray(parsed.perAnswer) ||
        parsed.perAnswer.length !== questions.length ||
        !parsed.overall
    ) {
        throw new Error('Invalid Gemini evaluation response');
    }

    return parsed;
}

// --------------------------------------------------
// FALLBACK EVALUATION
// --------------------------------------------------

function simpleEvaluate(session) {
    const {
        questions = [],
        answers = {}
    } = session;

    const per = [];
    let total = 0;

    for (let i = 0; i < questions.length; i++) {
        const ans = (answers[i] && answers[i].text) || '';
        const len = ans.trim().length;

        let base = 0;

        if (len === 0) {
            base = 0;
        } else if (len < 30) {
            base = 3;
        } else if (len < 80) {
            base = 6;
        } else {
            base = 8;
        }

        const diff = questions[i].difficulty || 'medium';

        const mult =
            diff === 'easy' ? 1 :
            diff === 'medium' ? 1.1 :
            1.2;

        const sc = Math.min(
            10,
            Math.round(base * mult)
        );

        per.push({
            index: i,
            score: sc,
            feedback: sc < 5
                ? 'Short or missing detail'
                : 'Reasonable answer'
        });

        total += sc;
    }

    const overall = questions.length
        ? Math.round(
            (total / (questions.length * 10)) * 100
        )
        : 0;

    return {
        perAnswer: per,
        overall: {
            score: overall,
            summary: 'Fallback heuristic evaluation.'
        }
    };
}

// --------------------------------------------------
// EVALUATE ANSWERS ENDPOINT
// --------------------------------------------------

app.post('/evaluate-answers', aiLimiter, async (req, res) => {
    try {
        const session = req.body;

        if (
            !session ||
            !Array.isArray(session.questions)
        ) {
            return res.status(400).json({
                ok: false,
                error: 'invalid payload'
            });
        }

        if (GEMINI_KEY) {
            try {
                const rawAi = await callGeminiEvaluate(session);

                const normalized = normalizeAiEvaluation(
                    rawAi,
                    session.questions.length
                );

                console.log(
                    'Normalized AI evaluation:',
                    JSON.stringify(normalized, null, 2)
                );

                return res.json({
                    ok: true,
                    ai: normalized
                });

            } catch (gErr) {
                console.warn(
                    'Gemini evaluation failed. Using fallback:',
                    gErr?.message || gErr
                );
            }
        }

        const fallback = simpleEvaluate(session);

        return res.json({
            ok: true,
            ai: fallback
        });

    } catch (err) {
        console.error('/evaluate-answers error:', err);

        return res.status(500).json({
            ok: false,
            error: 'evaluate failed'
        });
    }
});

// --------------------------------------------------
// SESSION STORAGE ENDPOINTS
// All endpoints require clientId.
// --------------------------------------------------

// SAVE SESSION
app.post('/submit-session', async (req, res) => {
    try {
        const payload = req.body || {};
        const clientId = payload.clientId;

        if (
            !clientId ||
            typeof clientId !== 'string'
        ) {
            return res.status(400).json({
                ok: false,
                error: 'clientId is required'
            });
        }

        let sessions = await loadSessions();

        const id = payload.id || uuidv4();

        const existingIndex = sessions.findIndex(
            s => s.id === id && s.clientId === clientId
        );

        const existingSession =
            existingIndex >= 0
                ? sessions[existingIndex]
                : null;

        const entry = {
            ...payload,
            id,
            clientId,
            createdAt: existingSession?.createdAt || Date.now(),
            updatedAt: Date.now()
        };

        if (existingIndex >= 0) {
            sessions[existingIndex] = entry;
        } else {
            sessions.push(entry);
        }

        await saveSessions(sessions);

        return res.json({
            ok: true,
            session: entry
        });

    } catch (err) {
        console.error('/submit-session error:', err);

        return res.status(500).json({
            ok: false,
            error: 'submit failed'
        });
    }
});

// GET ALL SESSIONS FOR THIS CLIENT
app.get('/sessions', async (req, res) => {
    try {
        const { clientId } = req.query;

        if (!clientId) {
            return res.status(400).json({
                ok: false,
                error: 'clientId is required'
            });
        }

        const sessions = await loadSessions();

        const filtered = sessions
            .filter(s => s.clientId === clientId)
            .sort(
                (a, b) =>
                    (b.createdAt || 0) - (a.createdAt || 0)
            );

        return res.json({
            ok: true,
            sessions: filtered
        });

    } catch (err) {
        console.error('GET /sessions error:', err);

        return res.status(500).json({
            ok: false,
            error: 'Failed to fetch sessions'
        });
    }
});

// GET ONE SESSION FOR THIS CLIENT
app.get('/sessions/:id', async (req, res) => {
    try {
        const { clientId } = req.query;

        if (!clientId) {
            return res.status(400).json({
                ok: false,
                error: 'clientId is required'
            });
        }

        const sessions = await loadSessions();

        const session = sessions.find(
            s =>
                s.id === req.params.id &&
                s.clientId === clientId
        );

        if (!session) {
            return res.status(404).json({
                ok: false,
                error: 'Session not found'
            });
        }

        return res.json({
            ok: true,
            session
        });

    } catch (err) {
        console.error('GET /sessions/:id error:', err);

        return res.status(500).json({
            ok: false,
            error: 'Failed to fetch session'
        });
    }
});

// DELETE ONE SESSION FOR THIS CLIENT
app.delete('/sessions/:id', async (req, res) => {
    try {
        const { clientId } = req.query;

        if (!clientId) {
            return res.status(400).json({
                ok: false,
                error: 'clientId is required'
            });
        }

        let sessions = await loadSessions();

        const before = sessions.length;

        sessions = sessions.filter(
            s => !(
                s.id === req.params.id &&
                s.clientId === clientId
            )
        );

        await saveSessions(sessions);

        return res.json({
            ok: true,
            removed: before - sessions.length
        });

    } catch (err) {
        console.error('DELETE /sessions/:id error:', err);

        return res.status(500).json({
            ok: false,
            error: 'Failed to delete session'
        });
    }
});

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get('/health', (req, res) => {
    res.json({
        ok: true
    });
});

// --------------------------------------------------
// STATIC FRONTEND SERVING
// --------------------------------------------------

app.use(express.static(publicDir));

const API_PREFIXES = [
    '/upload-resume',
    '/generate-questions',
    '/evaluate-answers',
    '/submit-session',
    '/sessions',
    '/health',
    '/api'
];

// SPA fallback for frontend routes.
// API routes that do not exist are not sent index.html.
app.use((req, res, next) => {
    if (req.method !== 'GET') {
        return next();
    }

    for (const prefix of API_PREFIXES) {
        if (req.path.startsWith(prefix)) {
            return next();
        }
    }

    res.sendFile(
        path.join(publicDir, 'index.html'),
        err => {
            if (err) next(err);
        }
    );
});

// --------------------------------------------------
// ERROR HANDLER
// --------------------------------------------------

app.use((err, req, res, next) => {
    console.error('Unhandled server error:', err);

    if (res.headersSent) {
        return next(err);
    }

    return res.status(500).json({
        ok: false,
        error: 'Internal server error'
    });
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, HOST, () => {
    console.log(
        `AI Interview Assistant backend running at http://${HOST}:${PORT}`
    );

    console.log(`Serving static files from: ${publicDir}`);

    if (GEMINI_KEY) {
        console.log('GEMINI_API_KEY is set');
    } else {
        console.log('GEMINI_API_KEY not set (AI calls will use fallback)');
    }
});
