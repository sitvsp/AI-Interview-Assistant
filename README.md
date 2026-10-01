# AI Interview Assistant

An AI-powered interview practice platform that generates personalized technical interview questions from a candidate's resume and evaluates their answers using the Google Gemini API.

## Overview

The **AI Interview Assistant** is a full-stack web application designed to simulate a technical interview.

The application allows a candidate to:

* Upload a resume in PDF or DOCX format
* Extract candidate information from the resume
* Generate personalized interview questions using Google Gemini
* Answer questions within a time limit
* Receive AI-based evaluation and feedback
* View interview scores and previous interview sessions on a dashboard

The project demonstrates the integration of **React, Node.js, Express, and a generative AI API** into a complete web application.

## Architecture

```text
                    ┌─────────────────────┐
                    │      React UI       │
                    │   Vite + Ant Design │
                    └──────────┬──────────┘
                               │
                               │ HTTP / Axios
                               ▼
                    ┌─────────────────────┐
                    │   Node.js Backend   │
                    │   Express Server    │
                    └───────┬─────┬───────┘
                            │     │
             Resume parsing│     │AI requests
                            │     │
                            ▼     ▼
                    ┌──────────┐ ┌──────────────┐
                    │ PDF/DOCX │ │ Google Gemini│
                    │ Parsing  │ │     API      │
                    └──────────┘ └──────────────┘
                            │
                            ▼
                    ┌─────────────────────┐
                    │   sessions.json     │
                    │ Interview Sessions  │
                    └─────────────────────┘
```

## Tech Stack

| Layer           | Technology                  |
| --------------- | --------------------------- |
| Frontend        | React, Vite, Ant Design     |
| Backend         | Node.js, Express            |
| HTTP Client     | Axios                       |
| AI              | Google Gemini API           |
| Resume Parsing  | pdf-parse, Mammoth          |
| File Upload     | Multer                      |
| Session Storage | JSON file (`sessions.json`) |
| Development     | VS Code, npm                |

## Key Features

### 1. Resume Upload

Candidates can upload their resume in:

* PDF
* DOCX

The backend extracts the resume text locally using `pdf-parse` or `Mammoth`.

Candidate information such as name, email, and phone number is also extracted from the resume text.

### 2. AI-Based Question Generation

The extracted resume text is sent to the backend and used to create a prompt for Google Gemini.

The AI generates:

* 2 Easy questions
* 2 Medium questions
* 2 Hard questions

The questions are then displayed to the candidate as an interactive interview.

### 3. Timed Interview

Each question has a time limit based on its difficulty.

```text
Easy   → 20 seconds
Medium → 60 seconds
Hard   → 120 seconds
```

The frontend maintains the current interview question, timer, and candidate answers.

### 4. AI Answer Evaluation

After completing the interview, the candidate's answers are sent to the backend.

Google Gemini evaluates each answer and provides:

* Individual score
* Feedback
* Overall score
* Overall performance summary

### 5. Interview Dashboard

Completed interviews are saved in `sessions.json`.

The dashboard allows the user to:

* View previous interview sessions
* Search sessions
* View candidate information
* View scores
* Open detailed interview results
* Delete sessions

## Application Flow

```text
1. Candidate uploads resume
              ↓
2. Backend extracts resume text
              ↓
3. Resume information is displayed
              ↓
4. Resume text is sent to Gemini
              ↓
5. Gemini generates 6 questions
              ↓
6. Candidate answers questions
              ↓
7. Answers are sent to backend
              ↓
8. Gemini evaluates answers
              ↓
9. Score + feedback are displayed
              ↓
10. Interview session is saved
              ↓
11. Results appear on Dashboard
```

## Repository Structure

```text
ai-interview-assistant/
│
├── backend/
│   ├── server.js
│   ├── package.json
│   ├── sessions.json
│   ├── .env
│   └── public/
│
├── frontend/
│   ├── src/
│   │   ├── api.js
│   │   ├── App.jsx
│   │   ├── pages/
│   │   │   ├── InterviewPage.jsx
│   │   │   ├── DashboardPage.jsx
│   │   │   └── ...
│   │   └── components/
│   │
│   ├── package.json
│   ├── .env
│   └── dist/
│
├── .gitignore
└── README.md
```

## Getting Started

### 1. Clone the repository

```bash
git clone <your-repository-url>

cd ai-interview-assistant
```

### 2. Install backend dependencies

```bash
cd backend
npm install
```

Create a `.env` file inside `backend/`:

```env
GEMINI_API_KEY=your_google_gemini_api_key
```

Start the backend:

```bash
node server.js
```

The backend runs on:

```text
http://localhost:4000
```

### 3. Install frontend dependencies

Open another terminal:

```bash
cd frontend
npm install
```

Create:

```text
frontend/.env
```

Add:

```env
VITE_API_URL=http://localhost:4000
```

Start the frontend:

```bash
npm run dev
```

Open:

```text
http://localhost:5173
```

## Environment Variables

### Backend

```env
GEMINI_API_KEY=your_google_gemini_api_key
```

### Frontend

```env
VITE_API_URL=http://localhost:4000
```

**Never commit `.env` files or API keys to GitHub.**

## API Endpoints

| Method | Endpoint              | Purpose                      |
| ------ | --------------------- | ---------------------------- |
| POST   | `/upload-resume`      | Upload and parse a resume    |
| POST   | `/generate-questions` | Generate interview questions |
| POST   | `/evaluate-answers`   | Evaluate interview answers   |
| POST   | `/submit-session`     | Save an interview session    |
| GET    | `/sessions`           | Retrieve interview sessions  |
| GET    | `/sessions/:id`       | Retrieve one session         |
| DELETE | `/sessions/:id`       | Delete a session             |
| GET    | `/health`             | Check backend status         |

## AI Integration

The backend communicates with the Google Gemini API using HTTP requests.

For question generation, the application sends the candidate's:

```text
Role + Resume Text
```

to Gemini.

For evaluation, it sends:

```text
Questions + Candidate Answers
```

to Gemini.

The backend then normalizes the AI response before returning it to the React frontend.

If the Gemini request fails, the application contains fallback logic for question generation and answer evaluation.

## Session Management

Interview sessions are currently stored in:

```text
backend/sessions.json
```

Each session contains information such as:

```text
Candidate information
Questions
Answers
AI evaluation
Overall score
Creation/completion timestamps
```

This file-based approach keeps the project simple for local development. A production version could replace it with a database such as MongoDB or PostgreSQL.

## Example AI Evaluation

The application produces feedback similar to:

```text
Question Score: 8/10

Feedback:
The answer correctly explains the main concept,
but could include a practical example.

Overall Score: 78/100
```

## Future Improvements

Possible improvements include:

* User authentication
* MongoDB/PostgreSQL database
* Persistent user profiles
* Interview history per user
* More detailed analytics
* Resume improvement suggestions
* Multiple interview roles
* HR and behavioral interview modes
* Voice-based interview interaction
* Speech-to-text answers
* More advanced AI evaluation
* Cloud deployment

## What This Project Demonstrates

This project demonstrates practical experience with:

* React component development
* REST API integration
* Node.js and Express
* File uploads and document parsing
* Generative AI API integration
* Asynchronous API calls
* State management in React
* JSON-based persistence
* Error handling and fallback logic
* Full-stack application architecture

## License

MIT License