const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const ergogen = require('./ergogen')


const app = express();

// binary results (case STLs) cannot go into JSON as they are: send them as base64 strings
const sendResults = (res, results) => res.status(201).type('json').send(JSON.stringify(
    { message: 'Data received', results },
    (key, value) => value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value
))
const PORT = process.env.PORT || 3001;
// the largest JSON body read (body-parser's limit: bytes, or a string such as '2mb'); a bigger one is answered 413.
// body-parser's own 100kb is less than a whole keyboard's config sent for Generate, and 1mb is what nginx takes by
// default: a bigger limit here needs nginx's client_max_body_size raised too
const JSON_BODY_LIMIT = process.env.JSON_BODY_LIMIT || '1mb';
// What a run that failed on a file the config names on GitHub is answered with, by the kind of failure (error.github,
// kicad/github_fetcher.js): 400 when GitHub has no such file (the config asks for one that is not there: removed or
// renamed), 502 when GitHub did not give it (another status, no answer, or not saying which commit is the newest).
// The answer carries the error's own message, which names the repo, the file and the commit.
const GITHUB_ERROR_STATUS = {
    missing: 400,
    'maybe-newer': 502,
    status: 502,
    unreachable: 502,
    timeout: 502,
};

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: JSON_BODY_LIMIT }));
app.use(bodyParser.urlencoded({ extended: true }));

// curl -X POST http://localhost:3000/api/ergogen -H "Content-Type: application/json" -d @raw.json
// Example API endpoint
// Helper function for error handling
const handleError = (error, res) => {
    const githubStatus = error.github && GITHUB_ERROR_STATUS[error.github.kind];
    if (githubStatus) {
        console.error(`Answered ${githubStatus}: ${error.message}`);
        res.status(githubStatus).json({
            success: false,
            error: {
                message: error.message,
            },
        });
    } else if (error.code === 'ERR_INVALID_ARG_VALUE') {
        res.status(400).json({
            success: false,
            error: {
                message: error.message,
                argumentName: error.argumentName,
                argumentValue: error.argumentValue,
            },
        });
    } else {
        console.error(error);
        res.status(500).json({
            success: false,
            error: {
                message: 'Internal server error',
            },
        });
    }
};

// API endpoint for ergogen.process
app.post('/api/ergogen', async (req, res) => {
    try {
        const data = req.body;
        const results = await ergogen.process(data, true, s => console.log(s));
        sendResults(res, results);
    } catch (error) {
        handleError(error, res);
    }
});

// API endpoint for ergogen.processBasic 
app.post('/api/ergogen/basic', async (req, res) => {
    try {
        const data = req.body;
        const results = await ergogen.processBasic(data, true, s => console.log(s));
        res.status(201).json({ message: 'Data received', results });
    } catch (error) {
        handleError(error, res);
    }
});

// Start the server when run, not when a test takes the app
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Server is running on http://localhost:${PORT}`);
    });
}

module.exports = app;
