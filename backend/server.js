
// server.js - AI Interview Assistant Backend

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

const GEMINI_KEY =
    process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';

const GEMINI_MODEL_SHORT = (
    process.env.GEMINI_MODEL || 'gemini-2.5-flash'
).replace(/^models\//, '');


// --------------------------------------------------
// MIDDLEWARE
// --------------------------------------------------

app.use(cors({
    origin: process.env.FRONTEND_URL
        ? process.env.FRONTEND_URL.split(',').map(url => url.trim())
        : true
}));

app.use(express.json({ limit: '2mb' }));

app.use(express.urlencoded({ extended: true, limit: '2mb' }));


// --------------------------------------------------
// RATE LIMITING
// --------------------------------------------------

const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        ok: false,
        error: 'Too many resume uploads. Please try again later.'
    }
});

const generateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        ok: false,
        error: 'Too many question generation requests.'
    }
});

const evaluateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        ok: false,
        error: 'Too many evaluation requests.'
    }
});


// --------------------------------------------------
// SESSION HELPERS
// --------------------------------------------------

async function loadSessions() {
    try {
        const txt = await fs.readFile(SESSIONS_FILE, 'utf8');

        const data = JSON.parse(txt || '[]');

        return Array.isArray(data) ? data : [];

    } catch (err) {

        if (err.code === 'ENOENT') {
            return [];
        }

        console.error('Session loading error:', err.message);

        throw err;
    }
}


async function saveSessions(data) {

    const tempFile = `${SESSIONS_FILE}.tmp`;

    await fs.writeFile(
        tempFile,
        JSON.stringify(data, null, 2),
        'utf8'
    );

    await fs.rename(tempFile, SESSIONS_FILE);
}


// --------------------------------------------------
// RESUME PARSING HELPERS
// --------------------------------------------------

function extractEmail(text) {

    const match = text.match(
        /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
    );

    return match ? match[0] : '';
}


function extractPhone(text) {

    const match = text.match(
        /(\+?\d{1,3}[\s-]?)?(\d{10}|\d{3}[\s-]\d{3}[\s-]\d{4})/
    );

    return match ? match[0] : '';
}


function extractName(text) {

    const lines = text
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    if (!lines.length) return '';

    return lines[0];
}


// --------------------------------------------------
// RESUME UPLOAD CONFIGURATION
// --------------------------------------------------

const upload = multer({

    storage: multer.memoryStorage(),

    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1
    },

    fileFilter: (req, file, cb) => {

        const allowedTypes = [
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ];

        const extension = path.extname(file.originalname).toLowerCase();

        if (
            extension === '.pdf' &&
            file.mimetype === 'application/pdf'
        ) {
            return cb(null, true);
        }

        if (
            extension === '.docx' &&
            allowedTypes.includes(file.mimetype)
        ) {
            return cb(null, true);
        }

        cb(new Error('Only PDF and DOCX files are supported.'));
    }
});


// --------------------------------------------------
// UPLOAD RESUME ENDPOINT
// --------------------------------------------------

app.post(
    '/upload-resume',
    uploadLimiter,
    upload.single('resume'),
    async (req, res) => {

        try {

            if (!req.file) {
                return res.status(400).json({
                    ok: false,
                    error: 'No file uploaded.'
                });
            }

            const buffer = req.file.buffer;

            const extension = path.extname(
                req.file.originalname
            ).toLowerCase();

            let rawText = '';

            if (extension === '.pdf') {

                const parsed = await pdfParse(buffer);

                rawText = parsed.text || '';

            } else if (extension === '.docx') {

                const result = await mammoth.extractRawText({
                    buffer
                });

                rawText = result.value || '';

            }

            if (!rawText.trim()) {

                return res.status(400).json({
                    ok: false,
                    error: 'No readable text found in resume.'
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

    }
);


// --------------------------------------------------
// QUESTION ANNOTATION / NORMALIZATION
// --------------------------------------------------

function annotateQuestions(aiQuestions = []) {

    const TIME_BY_DIFFICULTY = {
        easy: 20,
        medium: 60,
        hard: 120
    };

    function assignByIndex(index) {

        if (index < 2) return 'easy';

        if (index < 4) return 'medium';

        return 'hard';
    }

    return aiQuestions.map((q, index) => {

        const questionText = (
            q.text ||
            q.question ||
            q.prompt ||
            q.content?.parts?.[0]?.text ||
            ''
        ).toString().trim();

        const rawDifficulty = (
            q.difficulty ||
            q.level ||
            ''
        ).toString().toLowerCase();

        let difficulty = '';

        if (rawDifficulty.includes('easy')) {
            difficulty = 'easy';
        } else if (rawDifficulty.includes('medium')) {
            difficulty = 'medium';
        } else if (rawDifficulty.includes('hard')) {
            difficulty = 'hard';
        }

        if (!difficulty) {
            difficulty = assignByIndex(index);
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

            id: q.id || `q-${index}`,

            text: questionText || `Question ${index + 1}`,

            difficulty,

            timeLimit

        };

    });

}


// --------------------------------------------------
// GEMINI API HELPER
// --------------------------------------------------

async function callGeminiContents(promptText, responseSchema = null) {

    if (!GEMINI_KEY) {
        throw new Error('GEMINI_API_KEY not set.');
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

    const response = await axios.post(url, payload, {

        headers: {
            'Content-Type': 'application/json'
        },

        timeout: 30000

    });

    const text = response.data?.candidates?.[0]?.content?.parts
        ?.map(part => part.text || '')
        .join('');

    if (!text) {
        throw new Error('Empty response from Gemini.');
    }

    return text;
}


// --------------------------------------------------
// GEMINI QUESTION GENERATION
// --------------------------------------------------

async function callGeminiGenerateQuestions(role, resumeText) {

    if (!resumeText.trim()) {
        throw new Error('Resume text is empty.');
    }

    const prompt = `
You are an experienced technical interviewer.

Candidate role: ${role}

Candidate resume:

${resumeText}

Generate exactly SIX personalized technical interview questions.

STRICT REQUIREMENTS:

1. Generate exactly 2 EASY questions.
2. Generate exactly 2 MEDIUM questions.
3. Generate exactly 2 HARD questions.

4. Questions must be based on the candidate's actual:
   - Skills
   - Projects
   - Technologies
   - Technical knowledge
   - Experience mentioned in the resume

5. Do not generate generic questions unrelated to the resume.

6. Return questions in this exact order:
   Easy, Easy, Medium, Medium, Hard, Hard.

7. Each question must have:
   - text
   - difficulty

Return valid JSON matching the provided schema.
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

                            enum: [
                                'easy',
                                'medium',
                                'hard'
                            ]

                        }

                    },

                    required: [
                        'text',
                        'difficulty'
                    ]

                }

            }

        },

        required: ['questions']

    };

    const rawText = await callGeminiContents(
        prompt,
        schema
    );

    const parsed = JSON.parse(rawText);

    if (
        !Array.isArray(parsed.questions) ||
        parsed.questions.length !== 6
    ) {
        throw new Error(
            'Gemini did not return exactly six questions.'
        );
    }

    const questions = parsed.questions;

    const validQuestions = questions.every(q => {

        return (
            typeof q.text === 'string' &&
            q.text.trim().length > 0 &&
            ['easy', 'medium', 'hard'].includes(q.difficulty)
        );

    });

    if (!validQuestions) {
        throw new Error('Gemini returned malformed questions.');
    }

    const counts = {
        easy: 0,
        medium: 0,
        hard: 0
    };

    questions.forEach(q => {
        counts[q.difficulty]++;
    });

    if (
        counts.easy !== 2 ||
        counts.medium !== 2 ||
        counts.hard !== 2
    ) {
        throw new Error('Incorrect difficulty distribution.');
    }

    return questions;

}


// --------------------------------------------------
// FALLBACK QUESTION BANK
// --------------------------------------------------

function getFallbackQuestions(role) {

    const roleQuestions = {

        fullstack: [

            { text: 'What is JSX and why is it used in React?', difficulty: 'easy' },

            { text: 'Explain the difference between props and state in React.', difficulty: 'easy' },

            { text: 'How would you manage side effects in a React application?', difficulty: 'medium' },

            { text: 'Explain how authentication works in a React and Node.js application.', difficulty: 'medium' },

            { text: 'How would you optimize a React application experiencing unnecessary re-renders?', difficulty: 'hard' },

            { text: 'Design a scalable REST API for a job-matching platform.', difficulty: 'hard' }

        ],

        frontend: [

            { text: 'What is the virtual DOM in React?', difficulty: 'easy' },

            { text: 'Explain props and state in React.', difficulty: 'easy' },

            { text: 'How does useEffect work?', difficulty: 'medium' },

            { text: 'How do you handle API loading and error states?', difficulty: 'medium' },

            { text: 'How would you optimize a large React application?', difficulty: 'hard' },

            { text: 'How would you design a scalable frontend architecture?', difficulty: 'hard' }

        ],

        backend: [

            { text: 'What is Node.js?', difficulty: 'easy' },

            { text: 'What is middleware in Express?', difficulty: 'easy' },

            { text: 'Explain JWT authentication.', difficulty: 'medium' },

            { text: 'How do you handle errors in asynchronous Express routes?', difficulty: 'medium' },

            { text: 'How would you design a scalable backend system?', difficulty: 'hard' },

            { text: 'How would you handle high traffic and database bottlenecks?', difficulty: 'hard' }

        ]

    };

    return roleQuestions[role.toLowerCase()] || roleQuestions.fullstack;

}


// --------------------------------------------------
// GENERATE QUESTIONS ENDPOINT
// --------------------------------------------------

app.post(
    '/generate-questions',
    generateLimiter,
    async (req, res) => {

        try {

            const {
                role = 'fullstack',
                resumeText = ''
            } = req.body || {};

            if (
                typeof role !== 'string' ||
                typeof resumeText !== 'string' ||
                !resumeText.trim()
            ) {

                return res.status(400).json({

                    ok: false,

                    error: 'Valid role and resume text are required.'

                });

            }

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
                        gErr.message
                    );

                }

            }

            if (!aiQuestions.length) {

                aiQuestions = getFallbackQuestions(role);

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

                error: 'Question generation failed.'

            });

        }

    }
);


// --------------------------------------------------
// EVALUATION NORMALIZATION
// --------------------------------------------------

function normalizeAiEvaluation(parsed, questionsCount) {

    let perAnswerRaw = [];

    let overallRaw = null;

    if (Array.isArray(parsed)) {

        perAnswerRaw = parsed.filter(item =>
            item &&
            typeof item === 'object' &&
            (item.index !== undefined || item.feedback)
        );

        overallRaw = parsed.find(item =>
            item &&
            typeof item === 'object' &&
            item.score !== undefined &&
            item.index === undefined
        ) || null;

    } else if (parsed && typeof parsed === 'object') {

        perAnswerRaw = Array.isArray(parsed.perAnswer)
            ? parsed.perAnswer
            : [];

        overallRaw = parsed.overall || null;

    }

    const aiMap = new Map();

    perAnswerRaw.forEach(item => {

        const index = Number(item.index);

        // Only accept zero-based indexes.

        if (!Number.isInteger(index)) return;

        if (index < 0 || index >= questionsCount) return;

        if (!aiMap.has(index)) {
            aiMap.set(index, item);
        }

    });

    const perAnswer = [];

    for (let i = 0; i < questionsCount; i++) {

        const raw = aiMap.get(i);

        let score = Number(raw?.score);

        if (!Number.isFinite(score)) {
            score = 0;
        }

        score = Math.max(0, Math.min(10, score));

        perAnswer.push({

            index: i,

            score,

            feedback: raw?.feedback || 'No feedback provided.'

        });

    }

    let overallScore = Number(overallRaw?.score);

    if (!Number.isFinite(overallScore)) {
        overallScore = 0;
    }

    overallScore = Math.max(
        0,
        Math.min(100, overallScore)
    );

    const overall = {

        score: overallScore,

        summary: overallRaw?.summary ||
            'Evaluation completed.'

    };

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

    const promptHeader = `
You are an experienced technical interviewer.

Evaluate the candidate's answers carefully.

For every question:

1. Give a score between 0 and 10.
2. Evaluate technical correctness.
3. Evaluate explanation and clarity.
4. Evaluate completeness.
5. Provide short, constructive feedback.

An unanswered question must receive a score of 0.

Calculate the overall score between 0 and 100.

Return ONLY valid JSON in this format:

{
    "perAnswer": [
        {
            "index": 0,
            "score": 8,
            "feedback": "Good explanation..."
        }
    ],
    "overall": {
        "score": 80,
        "summary": "Overall performance..."
    }
}

IMPORTANT:
- Use zero-based indexes.
- Include exactly ${questions.length} perAnswer entries.
- Do not omit unanswered questions.
- Do not invent candidate answers.
`;

    let prompt = promptHeader;

    questions.forEach((q, i) => {

        const answer = (
            answers[i]?.text || ''
        ).toString();

        prompt += `
Question ${i + 1}:
${q.text}

Candidate Answer:
${answer || 'Not answered'}

`;

    });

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

    const rawText = await callGeminiContents(
        prompt,
        schema
    );

    return JSON.parse(rawText);

}


// --------------------------------------------------
// FALLBACK EVALUATION
// --------------------------------------------------

function simpleEvaluate(session) {

    const {
        questions = [],
        answers = {}
    } = session;

    const perAnswer = [];

    let total = 0;

    for (let i = 0; i < questions.length; i++) {

        const answer = (
            answers[i]?.text || ''
        ).trim();

        const len = answer.length;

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

        const difficulty = questions[i].difficulty || 'medium';

        const multiplier =
            difficulty === 'easy' ? 1 :
            difficulty === 'medium' ? 1.1 : 1.2;

        const score = Math.min(
            10,
            Math.round(base * multiplier)
        );

        perAnswer.push({

            index: i,

            score,

            feedback: score < 5
                ? 'Your answer is too short or missing important details.'
                : 'Reasonable answer. Try adding more technical details.'

        });

        total += score;

    }

    const overallScore = questions.length
        ? Math.round(
            (total / (questions.length * 10)) * 100
        )
        : 0;

    return {

        perAnswer,

        overall: {

            score: overallScore,

            summary: 'Fallback heuristic evaluation.'

        }

    };

}


// --------------------------------------------------
// EVALUATE ANSWERS ENDPOINT
// --------------------------------------------------

app.post(
    '/evaluate-answers',
    evaluateLimiter,
    async (req, res) => {

        try {

            const session = req.body;

            if (
                !session ||
                !Array.isArray(session.questions) ||
                session.questions.length === 0
            ) {

                return res.status(400).json({

                    ok: false,

                    error: 'Invalid evaluation payload.'

                });

            }

            if (
                !session.answers ||
                typeof session.answers !== 'object' ||
                Array.isArray(session.answers)
            ) {

                return res.status(400).json({

                    ok: false,

                    error: 'Answers are required.'

                });

            }

            let evaluation;

            if (GEMINI_KEY) {

                try {

                    const rawAi = await callGeminiEvaluate(session);

                    evaluation = normalizeAiEvaluation(
                        rawAi,
                        session.questions.length
                    );

                    console.log(
                        'Gemini evaluation completed.'
                    );

                } catch (gErr) {

                    console.warn(
                        'Gemini evaluation failed. Using fallback:',
                        gErr.message
                    );

                }

            }

            if (!evaluation) {

                evaluation = simpleEvaluate(session);

            }

            return res.json({

                ok: true,

                ai: evaluation

            });

        } catch (err) {

            console.error('/evaluate-answers error:', err);

            return res.status(500).json({

                ok: false,

                error: 'Answer evaluation failed.'

            });

        }

    }
);


// --------------------------------------------------
// SUBMIT / SAVE SESSION
// --------------------------------------------------

app.post('/submit-session', async (req, res) => {

    try {

        const payload = req.body;

        if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload)
        ) {

            return res.status(400).json({

                ok: false,

                error: 'Invalid session payload.'

            });

        }

        const clientId = payload.clientId;

        if (
            typeof clientId !== 'string' ||
            !clientId.trim()
        ) {

            return res.status(400).json({

                ok: false,

                error: 'clientId is required.'

            });

        }

        let sessions = await loadSessions();

        const id = payload.id
            ? String(payload.id)
            : uuidv4();

        const existingIndex = sessions.findIndex(
            s => s.id === id && s.clientId === clientId
        );

        const entry = {

            ...(existingIndex >= 0 ? sessions[existingIndex] : {}),

            ...payload,

            id,

            clientId,

            createdAt: existingIndex >= 0
                ? sessions[existingIndex].createdAt
                : Date.now(),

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

            error: 'Failed to save session.'

        });

    }

});


// --------------------------------------------------
// GET ALL SESSIONS FOR A CLIENT
// --------------------------------------------------

app.get('/sessions', async (req, res) => {

    try {

        const { clientId } = req.query;

        if (
            typeof clientId !== 'string' ||
            !clientId.trim()
        ) {

            return res.status(400).json({

                ok: false,

                error: 'clientId is required.'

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

        console.error('/sessions error:', err);

        return res.status(500).json({

            ok: false,

            error: 'Failed to load sessions.'

        });

    }

});


// --------------------------------------------------
// GET SESSION BY ID FOR A CLIENT
// --------------------------------------------------

app.get('/sessions/:id', async (req, res) => {

    try {

        const { clientId } = req.query;

        if (
            typeof clientId !== 'string' ||
            !clientId.trim()
        ) {

            return res.status(400).json({

                ok: false,

                error: 'clientId is required.'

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

                error: 'Session not found.'

            });

        }

        return res.json({

            ok: true,

            session

        });

    } catch (err) {

        console.error('/sessions/:id error:', err);

        return res.status(500).json({

            ok: false,

            error: 'Failed to retrieve session.'

        });

    }

});


// --------------------------------------------------
// DELETE SESSION FOR A CLIENT
// --------------------------------------------------

app.delete('/sessions/:id', async (req, res) => {

    try {

        const { clientId } = req.query;

        if (
            typeof clientId !== 'string' ||
            !clientId.trim()
        ) {

            return res.status(400).json({

                ok: false,

                error: 'clientId is required.'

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

        console.error('/sessions/:id delete error:', err);

        return res.status(500).json({

            ok: false,

            error: 'Failed to delete session.'

        });

    }

});


// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get('/health', (req, res) => {

    res.json({

        ok: true,

        message: 'AI Interview Assistant API is running.'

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

app.get('*', (req, res, next) => {

    for (const prefix of API_PREFIXES) {

        if (
            req.path === prefix ||
            req.path.startsWith(prefix + '/')
        ) {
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
// ERROR HANDLING
// --------------------------------------------------

app.use((err, req, res, next) => {

    console.error('Server error:', err);

    if (err instanceof multer.MulterError) {

        return res.status(
            err.code === 'LIMIT_FILE_SIZE' ? 413 : 400
        ).json({

            ok: false,

            error: err.code === 'LIMIT_FILE_SIZE'
                ? 'File size must not exceed 5MB.'
                : err.message

        });

    }

    if (err.message === 'Only PDF and DOCX files are supported.') {

        return res.status(400).json({

            ok: false,

            error: err.message

        });

    }

    return res.status(500).json({

        ok: false,

        error: 'Internal server error.'

    });

});


// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, HOST, () => {

    console.log(
        `AI Interview Assistant running at http://${HOST}:${PORT}`
    );

    console.log(`Serving frontend from: ${publicDir}`);

    if (GEMINI_KEY) {

        console.log('Gemini API key is configured.');

    } else {

        console.log(
            'Gemini API key is missing. Fallback questions and evaluation will be used.'
        );

    }

});
