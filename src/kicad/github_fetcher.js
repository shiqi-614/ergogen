const axios = require('axios');
const Cache = require('./cache');

const GITHUB_RAW_BASE_URL = 'https://raw.githubusercontent.com';
const GITHUB_API_URL = 'https://api.github.com';
const MONTH = 30 * 24 * 60 * 60 * 1000;
// A repo's main branch is looked up at most this often: GitHub allows 60 API requests an hour without a token.
const RECHECK_MS = 5 * 60 * 1000;

// What this module keeps, for every run of the process (on the server, every request's):
// - the files' texts by "<repo>/<file>", written and read by fetchFromGithub. A file is kept until its repo changes it
//   (checkRepo drops it, and the other caches' copies, with Cache.forget), not for a fixed time: the time to live only
//   clears out files nothing has asked for in a month;
const gitCache = new Cache('github', MONTH);
// - per repo, the commit the cached files were last checked against and the blob id of each of its files, written by
//   checkRepo, read by checkRepo and blobOf;
const repoCache = new Cache('github_repos', MONTH);
// - per repo, when checkRepo last asked for its head commit, and the answer (a promise), which checkRepo gives again
//   for RECHECK_MS;
const checks = new Map();
// - per repo whose last check GitHub did not answer, why (unanswered's), written by checkRepo, read by the errors of the
//   repo's downloads (GithubFileError);
const unchecked = new Map();
// - the downloads under way by key, so that a file several parts ask for at once is downloaded once (fetchFromGithub).
const downloads = new Map();

// some callers give the repo with a trailing slash
const repoName = name => name.replace(/\/+$/, '');

function getKey(github) {
    return [repoName(github.repo), github.file].join("/");
}

// an error of axios that is a timeout: the system's (ETIMEDOUT), or axios's own when a request has a timeout
const isTimeout = error => error.code === 'ETIMEDOUT' || (error.code === 'ECONNABORTED' && /timeout/i.test(error.message));

// Why GitHub's API did not say which commit is the newest: {why: in words, resetAt: when it answers again (ms), if it
// said so}. Its hourly limit used up is read off its rate limit headers, which it shows to browsers too.
const unanswered = error => {
    const response = error.response;
    if (!response) {
        return { why: isTimeout(error) ? 'it did not answer in time' : `it could not be reached (${error.code || error.message})`, resetAt: null };
    }
    const headers = response.headers || {};
    const header = name => typeof headers.get === 'function' ? headers.get(name) : headers[name];
    const limit = header('x-ratelimit-limit');
    const reset = Number(header('x-ratelimit-reset'));
    if (String(header('x-ratelimit-remaining')) === '0' && limit && reset) {
        return { why: `it answers ${limit} requests an hour, and they are used up`, resetAt: reset * 1000 };
    }
    return { why: `it answered ${response.status}`, resetAt: null };
};

// when to try again, in words: when GitHub answers again, as of now, or later
const retryAt = resetAt => {
    if (!resetAt) return 'later';
    const minutes = Math.max(1, Math.ceil((resetAt - Date.now()) / 60000));
    return minutes === 1 ? 'in a minute' : `in ${minutes} minutes`;
};

// the commit at the head of the repo's main branch, as GitHub's API says
const headCommit = async repo => {
    const { data } = await axios.get(`${GITHUB_API_URL}/repos/${repo}/commits/main`, {
        headers: { Accept: 'application/vnd.github.sha' }
    });
    return String(data).trim();
};

// the blob id of each file of a commit ({path: id}), or null when GitHub does not list them all
const blobsAt = async (repo, commit) => {
    let blobs = null;
    try {
        const { data } = await axios.get(`${GITHUB_API_URL}/repos/${repo}/git/trees/${commit}?recursive=1`);
        if (!data.truncated) {
            blobs = {};
            for (const entry of data.tree) {
                if (entry.type === 'blob') blobs[entry.path] = entry.sha;
            }
        }
    } catch (error) {
        console.warn(`Can't list the files of ${repo}:`, error.message);
    }
    return blobs;
};

// the files whose blob id differs between two lists of a repo's files, one in only one of them too
const changedPaths = (before, after) =>
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(path => before[path] !== after[path]);

// The commit at the head of the repo's main branch. Files it changed since the last check are dropped from every
// cache first, so the next fetch downloads them again. Without an answer from GitHub (offline, rate limited) the
// cached files stay in use, as of the last commit seen, or null for none.
function checkRepo(name) {
    const repo = repoName(name);
    const last = checks.get(repo);
    if (last && Date.now() - last.at < RECHECK_MS) return last.commit;
    const commit = (async () => {
        const known = repoCache.get(repo);
        let head;
        try {
            head = await headCommit(repo);
        } catch (error) {
            const not = unanswered(error);
            unchecked.set(repo, not);
            console.warn(`Can't check ${repo} for changes (GitHub: ${not.why}; try again ${retryAt(not.resetAt)}), using the cached files`
                + (known ? ` as of commit ${known.commit.slice(0, 7)}` : ''));
            return known ? known.commit : null;
        }
        unchecked.delete(repo);
        if (known && known.commit === head) {
            repoCache.set(repo, known);
            return head;
        }
        const blobs = await blobsAt(repo, head);
        // without both lists of files, all of the repo's go
        Cache.forget(repo, known && blobs ? changedPaths(known.blobs, blobs) : null);
        if (blobs) {
            repoCache.set(repo, { commit: head, blobs });
        } else {
            repoCache.delete(repo);
        }
        return head;
    })();
    checks.set(repo, { at: Date.now(), commit });
    return commit;
}

// The blob id of a file at the commit checkRepo last saw: undefined while that commit's files aren't known (GitHub
// didn't answer), null when the commit has no such file.
function blobOf(name, path) {
    const known = repoCache.get(repoName(name));
    if (!known) return undefined;
    return known.blobs[path] || null;
}

// where a file of a commit (or of a branch) is downloaded from
function rawUrl(name, ref, path) {
    const file = path.split('/').map(encodeURIComponent).join('/');
    return `${GITHUB_RAW_BASE_URL}/${repoName(name)}/${ref}/${file}`;
}

// A download from GitHub that failed, as an error whose message says which file of which repo, at which commit (or
// on the main branch, when no commit is known), why, and what to do, in English (a host can say it in its own words:
// ergogen-gui's zh.ts). error.github is {kind, repo, file, commit}, for a host that answers by the kind (the server's
// status):
// - missing: GitHub has no such file at the newest commit it named, or on main;
// - maybe-newer: none at the commit last seen, which is what files come from while GitHub does not say which commit
//   is the newest (checkRepo): the file may have been added since;
// - status: GitHub answered another status; unreachable: no answer; timeout: no answer in time.
// The axios error is error.cause, and its response and code stay on the error: preview_pcb.js reads
// error.response.status.
class GithubFileError extends Error {
    constructor(cause, github, commit) {
        const repo = repoName(github.repo);
        const file = github.file;
        const short = commit && commit.slice(0, 7);
        const at = commit ? `commit ${short}` : 'branch main';
        const status = cause.response && cause.response.status;
        const not = unchecked.get(repo);
        let kind, message;
        if (status === 404 && commit && not) {
            kind = 'maybe-newer';
            message = `There is no file ${file} in ${repo} at commit ${short}. That is the newest commit known here, as GitHub `
                + `did not answer which one is the newest (${not.why}); the file may have been added since. `
                + `Try again ${retryAt(not.resetAt)}.`;
        } else if (status === 404) {
            kind = 'missing';
            message = `There is no file ${file} in ${repo} (${at}): it may have been removed or renamed`;
        } else if (status) {
            kind = 'status';
            message = `GitHub answered ${status} to the download of ${file} from ${repo} (${at}). Try again later.`;
        } else if (isTimeout(cause)) {
            kind = 'timeout';
            message = `GitHub did not answer in time to the download of ${file} from ${repo} (${at}). Try again later.`;
        } else {
            kind = 'unreachable';
            message = `Could not reach GitHub to download ${file} from ${repo} (${at}): ${cause.code || cause.message}. Try again later.`;
        }
        super(message);
        this.name = 'GithubFileError';
        this.github = { kind, repo, file, commit: commit || null };
        this.cause = cause;
        this.response = cause.response;
        this.code = cause.code;
    }
}

async function fetchFromGithub(github) {
    const key = getKey(github);
    const commit = await checkRepo(github.repo);

    if (gitCache.has(key)) {
        return gitCache.get(key);
    }

    if (!downloads.has(key)) {
        downloads.set(key, (async () => {
            // a file of a known commit never changes, and all files of a run come from the same commit
            const url = `${GITHUB_RAW_BASE_URL}/${repoName(github.repo)}/${commit || 'main'}/${github.file}`;
            let data;
            try {
                ({ data } = await axios.get(url));
            } catch (error) {
                throw new GithubFileError(error, github, commit);
            }
            const response = { data };

            // keep the file's text, with when it was fetched
            gitCache.set(key, response);


            return response;
        })().finally(() => downloads.delete(key)));
    }

    try {
        return await downloads.get(key);
    } catch (error) {
        console.error('Error fetching data:', error.message);
        throw error;
    }
}

module.exports = { fetchFromGithub, checkRepo, blobOf, rawUrl, GithubFileError };
