const m = require('makerjs')

const deepcopy = exports.deepcopy = value => {
    if (value === undefined) return undefined
    return JSON.parse(JSON.stringify(value))
}

// One item of a section (an outline, a pcb, a case, an assembly) made on its own. With errors, the collector of the
// tolerant mode a host can ask for (ergogen-gui's preview), a failure is noted under the item's name and the other
// items go on; without, it fails the whole run as before.
const describe = error => (error && error.message) || String(error)
exports.attempt = async (errors, qname, make) => {
    if (!errors) return make()
    try {
        return await make()
    } catch (error) {
        errors[qname] = describe(error)
        return undefined
    }
}
exports.attemptSync = (errors, qname, make) => {
    if (!errors) return make()
    try {
        return make()
    } catch (error) {
        errors[qname] = describe(error)
        return undefined
    }
}

const splitMirrorPoints = exports.splitMirrorPoints = (points)  => {
    const mirror_points = {};
    const normal_points = {};

    for (const [key, value] of Object.entries(points)) {
        if (key.startsWith('mirror_')) {
            const newKey = key.replace(/^mirror_/, '');
            const newValue = value.clone();
            newValue.meta.name = value.meta.name.replace(/^mirror_/, '');
            newValue.meta.colrow = value.meta.colrow.replace(/^mirror_/, '');
            mirror_points[newKey] = newValue;
        } else {
            normal_points[key] = value;
        }
    }

    return { mirror_points, normal_points };
}

const filterByAsym = exports.filterByAsym = (obj, excludeValue = 'source') => {
    return Object.fromEntries(
        Object.entries(obj).filter(([_, value]) => value.asym !== excludeValue)
    );
}

const convertArrayFieldToObject = exports.convertArrayFieldToObject = (data, fieldName)  => {
    if (data[fieldName] && Array.isArray(data[fieldName])) {
        data[fieldName] = { ...data[fieldName] };
    } 
    return data[fieldName];
}

// Where a module's footprint lands: the module's point, shifted by the footprint's place on the module board, then
// turned about itself by the footprint's angle there
exports.pointOnModule = (modulePoint, footprintWhere = {}) => {
    const point = modulePoint.clone()
    point.meta.mirrored = false
    point.shift(footprintWhere.shift || [0, 0])
    point.rotate(footprintWhere.rotate || 0, [point.x, point.y])
    return point
}

// No part of a key, or of a path to one ($extends, {{...}}, a filter's keys), can be one of these: from the config's
// own objects they lead to what every object shares (Object.prototype, the Object function), and a server runs every
// config in one process. The error is a config error as assert.js makes them (it needs this file, so it can't be
// used here), which the server answers 400 with its message.
const unsafe = ['__proto__', 'constructor', 'prototype']
const checkKey = exports.checkKey = key => {
    const part = key.split('.').find(level => unsafe.includes(level))
    if (part === undefined) return
    const error = new Error(`Key "${key}" can't be used: "${part}" would reach past the config, into what every object shares!`)
    error.code = 'ERR_INVALID_ARG_VALUE'
    error.argumentName = key
    error.argumentValue = part
    throw error
}

const deep = exports.deep = (obj, key, val) => {
    checkKey(key)
    const levels = key.split('.')
    const last = levels.pop()
    let step = obj
    for (const level of levels) {
        step[level] = step[level] || {}
        step = step[level]
    }
    if (val === undefined) return step[last]
    step[last] = val
    return obj
}

exports.template = (str, vals={}) => {
    const regex = /\{\{([^}]*)\}\}/g
    let res = str
    let shift = 0
    for (const match of str.matchAll(regex)) {
        const replacement = (deep(vals, match[1]) || '') + ''
        res = res.substring(0, match.index + shift)
            + replacement
            + res.substring(match.index + shift + match[0].length)
        shift += replacement.length - match[0].length
    }
    return res
}

const eq = exports.eq = (a=[], b=[]) => {
    return a[0] === b[0] && a[1] === b[1]
}

const line = exports.line = (a, b) => {
    return new m.paths.Line(a, b)
}

exports.circle = (p, r) => {
    return {paths: {circle: new m.paths.Circle(p, r)}}
}

exports.rect = (w, h, o=[0, 0]) => {
    const res = {
        top:    line([0, h], [w, h]),
        right:  line([w, h], [w, 0]),
        bottom: line([w, 0], [0, 0]),
        left:   line([0, 0], [0, h])
    }
    return m.model.move({paths: res}, o)
}

exports.poly = (arr) => {
    let counter = 0
    let prev = arr[arr.length - 1]
    const res = {
        paths: {}
    }
    for (const p of arr) {
        if (eq(prev, p)) continue
        res.paths['p' + (++counter)] = line(prev, p)
        prev = p
    }
    return res
}

exports.bbox = (arr) => {
    let minx = Infinity
    let miny = Infinity
    let maxx = -Infinity
    let maxy = -Infinity
    for (const p of arr) {
        minx = Math.min(minx, p[0])
        miny = Math.min(miny, p[1])
        maxx = Math.max(maxx, p[0])
        maxy = Math.max(maxy, p[1])
    }
    return {low: [minx, miny], high: [maxx, maxy]}
}

const farPoint = exports.farPoint = [1234.1234, 2143.56789]

exports.union = exports.add = (a, b) => {
    return m.model.combine(a, b, false, true, false, true, {
        farPoint
    })
}

exports.subtract = (a, b) => {
    return m.model.combine(a, b, false, true, true, false, {
        farPoint
    })
}

exports.intersect = (a, b) => {
    return m.model.combine(a, b, true, false, true, false, {
        farPoint
    })
}

exports.stack = (a, b) => {
    return {
        models: {
            a, b
        }
    }
}


// the key a GitHub file is cached under: "owner/repo/path"
exports.getGithubKey = (github) => {
    return [github.repo, github.file].join("/");
}

const semver = exports.semver = (str, name='') => {
    let main = str.split('-')[0]
    if (main.startsWith('v')) {
        main = main.substring(1)
    }
    while (main.split('.').length < 3) {
        main += '.0'
    }
    if (/^\d+\.\d+\.\d+$/.test(main)) {
        const parts = main.split('.').map(part => parseInt(part, 10))
        return {major: parts[0], minor: parts[1], patch: parts[2]}
    } else throw new Error(`Invalid semver "${str}" at ${name}!`)
}

const satisfies = exports.satisfies = (current, expected) => {
    if (current.major === undefined) current = semver(current)
    if (expected.major === undefined) expected = semver(expected)
    return current.major === expected.major && (
        current.minor > expected.minor || (
            current.minor === expected.minor && 
            current.patch >= expected.patch
        )
    )
}

exports.createDefaultKey = (units) => ({
    stagger: units.$default_stagger,
    spread: units.$default_spread,
    splay: units.$default_splay,
    origin: [0, 0],
    orient: 0,
    shift: [0, 0],
    rotate: 0,
    adjust: {},
    width: units.$default_width,
    height: units.$default_height,
    padding: units.$default_padding,
    autobind: units.$default_autobind,
    skip: false,
    asym: 'both',
    colrow: '{{col.name}}_{{row}}',
    name: '{{zone.name}}_{{colrow}}',
});
