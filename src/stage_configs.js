// Where kicadgen (which makes the KiCad projects) answers: on this machine while developing, else the server's
// container. The stage is NODE_ENV in Node, window.stage in a browser, production without either.
// KICADGEN_TIMEOUT_MS: how long a pcb's KiCad project may take before kicadgen counts as not answering for it. A pcb
// takes about 20 s on the server, and ergogen-gui gives up on a Generate after 3 minutes: with one pcb stuck and
// two more to make, the answer still comes in time to say which one.
const stage_configs = {
    development: {
        KICADGEN_API_URL: 'http://127.0.0.1:5001/generate',
        KICADGEN_TIMEOUT_MS: 90000,
    },
    production: {
        KICADGEN_API_URL: 'http://kicadgen:5001/generate',
        KICADGEN_TIMEOUT_MS: 90000,
    },
}

const stage = () => {
    if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV) return process.env.NODE_ENV
    if (typeof window !== 'undefined' && window.stage) return window.stage
    return 'production'
}

module.exports = stage_configs[stage()]
