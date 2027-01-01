// Wire harness tables for a pcb whose boards are folded into 3D (points.zones.<zone>.curve, parts with fold:): for
// each net wired by hand between boards, the boards it is on, joined in the order that makes the shortest chain, and
// its lead from the chain's end to a pin of a connector. Every length is straight, in 3D, from pad to pad (a board's
// pads on that net, their middle); a cut length adds the slack (a factor and a margin), a lead the service length on
// top (what taking the floor off needs). For each pair of boards a wire joins it also gives what a cable or a flex
// strip between them has to span: the boards' angle and the least gap between their edges. And it gives each line as one
// wire through its boards instead: its cut and where its insulation is opened at each board on the way.
//
// The spec is data (config.harness, or the CLI's spec file):
//
//   pcb: curved_right            # default: every pcb
//   lines: ^(row|col)            # the nets to wire, a regex (default ^(row|col)); a net on one board only has its lead
//   at: ^idc_                    # the footprints (their references, a regex) whose pads put a line on a board: the
//                                # contacts its wire is pressed into, say (default every footprint's but the leads')
//   leads:                       # a connector (the pcb's footprint name) and the nets it takes, a regex
//     ph_rows: ^row
//     ph_cols: ^col
//   lead_from: end               # the board a line's lead leaves from (default end):
//                                #   end:     the chain's last board, the chain the shortest path that ends nearest
//                                #            the lead's pin
//                                #   nearest: the line's board nearest the lead's pin, the chain the shortest path
//                                #            with both ends free (the lead may then leave from a board in its middle)
//   exit:                        # where a wire leaves the mated plug, from each pin, in the footprint's own frame
//     ph_rows: [0, 9.6, 2.4]     # (KiCad's: y down; z over the board's top); default the pin itself
//   slack: [1.5, 10]             # cut = straight * 1.5 + 10 (default)
//   service: 0                   # more on each lead (default 0)
//
// A connector's pin on a line's net (its entry's nets: in pcbs) is that line's; the other lines take the pins on no
// net, the ones that make the least total, chains and leads together. Run:
// node src/harness.js <config> [<spec.yaml>]

const m = require('makerjs')
const yaml = require('js-yaml')
const curve = require('./curve')
const sx = require('./kicad/sexpr')
const {role} = require('./kicad/matrix')

const BOARD = 1.6
const DEG = 180 / Math.PI
const sub = (p, q) => p.map((v, i) => v - q[i])
const dist = (p, q) => Math.hypot(...sub(p, q))
const mid = ps => ps[0].map((_, i) => ps.reduce((s, p) => s + p[i], 0) / ps.length)
const num = v => parseFloat(v)

// The preview board's footprints: reference, its pads (flat layout coordinates: KiCad's y negated) and their sides
const readBoard = (text) => {
    const root = sx.parse(text)[0]
    return sx.children(root, 'footprint').map(fp => {
        const at = sx.child(fp, 'at'), X = num(at[1]), Y = num(at[2]), r = (num(at[3]) || 0) / DEG
        const ref = sx.str((sx.children(fp, 'property').find(p => sx.str(p[1]) === 'Reference') || [])[2])
        const flat = ([px, py]) => [X + px * Math.cos(r) + py * Math.sin(r), -(Y - px * Math.sin(r) + py * Math.cos(r))]
        const pads = sx.children(fp, 'pad').map(pad => {
            const pat = sx.child(pad, 'at'), net = sx.child(pad, 'net')
            const layers = (sx.child(pad, 'layers') || []).slice(1).map(sx.str)
            return {num: sx.str(pad[1]), net: net && sx.str(net[2]), at: flat([num(pat[1]), num(pat[2])]),
                front: layers.includes('F.Cu') && !layers.includes('*.Cu')}
        })
        return {ref, flat, pads}
    })
}

// the shortest path through the points d's indices stand for, ending at `end` (an index), exact for the few boards a
// line has (Held and Karp's dynamic program): its length and order
const shortestPath = (n, d, end) => {
    const full = (1 << n) - 1, best = Array.from({length: 1 << n}, () => new Array(n).fill(Infinity))
    const from = Array.from({length: 1 << n}, () => new Array(n).fill(-1))
    for (let i = 0; i < n; i++) best[1 << i][i] = 0
    for (let set = 1; set <= full; set++) for (let j = 0; j < n; j++) {
        if (!(set & (1 << j)) || best[set][j] === Infinity) continue
        for (let k = 0; k < n; k++) {
            if (set & (1 << k)) continue
            const next = set | (1 << k), length = best[set][j] + d(j, k)
            if (length < best[next][k]) { best[next][k] = length; from[next][k] = j }
        }
    }
    let last = 0, length = Infinity
    for (let j = 0; j < n; j++) if (best[full][j] + end(j) < length) { length = best[full][j] + end(j); last = j }
    const order = []
    for (let set = full, j = last; j >= 0;) { order.unshift(j); const p = from[set][j]; set &= ~(1 << j); j = p }
    return {length, order}
}

// a cost no pin a line may take comes near
const BARRED = 1e12

// the least-cost assignment of rows to distinct columns (cost[i][j], rows <= columns), by trying every pin for every
// line in turn (Kuhn and Munkres' method with potentials)
const assign = (cost) => {
    const n = cost.length, k = cost[0].length, u = new Array(n + 1).fill(0), v = new Array(k + 1).fill(0)
    const p = new Array(k + 1).fill(0), way = new Array(k + 1).fill(0)
    for (let i = 1; i <= n; i++) {
        p[0] = i
        let j0 = 0
        const minv = new Array(k + 1).fill(Infinity), used = new Array(k + 1).fill(false)
        do {
            used[j0] = true
            const i0 = p[j0]
            let delta = Infinity, j1 = 0
            for (let j = 1; j <= k; j++) if (!used[j]) {
                const cur = cost[i0 - 1][j - 1] - u[i0] - v[j]
                if (cur < minv[j]) { minv[j] = cur; way[j] = j0 }
                if (minv[j] < delta) { delta = minv[j]; j1 = j }
            }
            for (let j = 0; j <= k; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta } else minv[j] -= delta
            j0 = j1
        } while (p[j0] !== 0)
        do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1 } while (j0)
    }
    const of = new Array(n)
    for (let j = 1; j <= k; j++) if (p[j]) of[p[j] - 1] = j - 1
    return of
}

// The lines one connector takes: each line's chain through its boards and its lead to one of the pins, distinct pins
// for the least total of chains and leads. at: each line's boards' points; pins: the pins' points; from: the spec's
// lead_from; allowed(line, pin): whether the line may take the pin (default any). Gives each line's {order (of its
// boards), pin, board (the lead's), lead (its length)}, a line left no pin it may take an error.
const route = (at, pins, from = 'end', allowed = () => true) => {
    const d = ps => (i, j) => dist(ps[i], ps[j])
    let options
    if (from === 'end') options = at.map(ps => pins.map(p => {
        const {length, order} = shortestPath(ps.length, d(ps), i => dist(ps[i], p)), board = order[order.length - 1]
        return {order, board, lead: dist(ps[board], p), total: length}
    }))
    else if (from === 'nearest') options = at.map(ps => {
        const {length, order} = shortestPath(ps.length, d(ps), () => 0)
        return pins.map(p => {
            const board = ps.reduce((b, q, i) => dist(q, p) < dist(ps[b], p) ? i : b, 0)
            return {order, board, lead: dist(ps[board], p), total: length + dist(ps[board], p)}
        })
    })
    else throw new Error(`harness: lead_from "${from}" is neither end nor nearest`)
    const of = assign(options.map((row, i) => row.map((o, j) => allowed(i, j) ? o.total : BARRED)))
    of.forEach((j, i) => {
        if (allowed(i, j)) return
        throw Object.assign(new Error(`harness: no pin left for line ${i}`), {line: i})
    })
    return options.map((row, i) => ({order: row[of[i]].order, pin: of[i], board: row[of[i]].board, lead: row[of[i]].lead}))
}

// A connector's pins: its numbered pads, one each, in order (a pad without a number, such as KiCad's mounting pads
// "MP", is not a pin)
const pinsOf = pads => Object.values(pads.reduce((byNum, pad) => ({...byNum, [pad.num]: byNum[pad.num] || pad}), {}))
    .filter(pad => /^\d+$/.test(pad.num)).sort((p, q) => num(p.num) - num(q.num))

// Which pins of a connector each of its lines (names) may take: a pin on a line's net only that line, a pin on no net
// any line not so fixed, a pin on another net none. A pin on a line the connector does not take is an error. Gives
// allowed(line index, pin index).
const pinRule = (names, pins, lineRe, connector, known) => {
    const fixed = {}
    pins.forEach((pad, j) => {
        if (!pad.net || !lineRe.test(pad.net)) return
        if (!names.includes(pad.net)) throw new Error(`harness: pin ${pad.num} of "${connector}" is on ${pad.net}, ` +
            (known(pad.net) ? 'a line it does not take' : 'which no board has'))
        fixed[pad.net] = j
    })
    return (i, j) => names[i] in fixed ? fixed[names[i]] === j : !pins[j].net
}

// The pcb's footprints on its preview board that are placed on a point (the keys' parts known by the references the
// preview gives them, the others by name), with each one's point (pointOf, by reference) and board (boardOf: its
// point's name), and where a place on one is in 3D: in3d(f, [x, y], z), z over the board's top, moved by the point's
// fold; padAt(f, pad), on the board's top or bottom face (a through hole's wire on the bottom)
const placedFootprints = (pcb, top) => {
    const pointOf = {}
    for (const [name, fp] of Object.entries(pcb.footprints)) {
        const part = role(name)
        pointOf[part ? part + fp.point.meta.index : name] = fp.point
    }
    const footprints = readBoard(pcb.preview.kicad_pcb).filter(f => pointOf[f.ref])
    const in3d = (f, [x, y], z) => curve.apply(curve.foldOf(pointOf[f.ref]), [x, y, top + z])
    const padAt = (f, pad) => in3d(f, pad.at, pad.front ? 0 : -BOARD)
    const boardOf = f => pointOf[f.ref].meta.name
    return {footprints, pointOf, boardOf, in3d, padAt}
}

// The pcb's boards in 3D: know(name, point) notes a board by a point on it (its first one counts), and
// segments(names, at) gives the wires of a chain through known boards (in that order, at: where it is on each), each
// straight from board to board with what a cable or a flex strip between the two has to span: how far apart their
// middles are, their angle and the least gap between their edges
const boardsOf = (pcb, top) => {
    // the boards' edges (the outline loop each key's point is in), for the gaps; each board's normal
    const loops = m.model.findChains(pcb.outlines.raw).map(c => m.chain.toKeyPoints(c, 0.5))
    const inside = (loop, [x, y]) => loop.reduce((odd, [x1, y1], i) => {
        const [x2, y2] = loop[(i + 1) % loop.length]
        return (y1 > y) !== (y2 > y) && x < x1 + (y - y1) * (x2 - x1) / (y2 - y1) ? !odd : odd
    }, false)
    const boards = {}
    const know = (name, point) => boards[name] || (boards[name] = (() => {
        const loop = loops.find(l => inside(l, [point.x, point.y])) || []
        const F = curve.foldOf(point)
        return {
            normal: curve.turn(F, [0, 0, 1]),
            middle: curve.apply(F, [point.x, point.y, top - BOARD / 2]),
            edge: loop.flatMap(([x, y]) => [curve.apply(F, [x, y, top]), curve.apply(F, [x, y, top - BOARD])]),
        }
    })())
    const pair = (a, b) => {
        const A = boards[a], B = boards[b]
        const cos = A.normal.reduce((s, v, i) => s + v * B.normal[i], 0)
        let gap = Infinity
        for (const p of A.edge) for (const q of B.edge) gap = Math.min(gap, dist(p, q))
        return {apart: dist(A.middle, B.middle), angle: Math.acos(Math.min(1, cos)) * DEG, gap}
    }
    const segments = (names, at) => names.slice(1).map((to, k) =>
        ({from: names[k], to, straight: dist(at[k], at[k + 1]), ...pair(names[k], to)}))
    return {know, segments}
}

// The lines a connector (its footprint f) takes: of those no connector before took (taken), the ones whose nets
// netRe matches. Each line's chain through its boards and its lead from there to a pin, as harness gives them but the
// cut lengths.
const leadsOf = (f, netRe, lines, taken, {spec, lineRe, in3d, padAt, segments}) => {
    const connector = f.ref
    const exit = (spec.exit || {})[connector]
    const pins = pinsOf(f.pads)
    // the connector's pins, where their wires leave the plug
    const pinAt = pins.map(pad => {
        if (!exit) return padAt(f, pad)
        const [lx, ly] = [pad.at[0], pad.at[1]]
        const pin = f.flat([0, 0]), dx = f.flat([exit[0], exit[1]])
        return in3d(f, [lx + dx[0] - pin[0], ly + dx[1] - pin[1]], exit[2])
    })
    const names = Object.keys(lines).filter(n => new RegExp(netRe).test(n) && !taken.has(n)).sort()
    if (names.length > pins.length) throw new Error(`harness: ${names.length} lines for the ${pins.length} pins of "${connector}"`)
    const ats = names.map(n => Object.values(lines[n]).map(mid))
    const allowed = pinRule(names, pins, lineRe, connector, n => n in lines)
    let routes
    try { routes = route(ats, pinAt, spec.lead_from, allowed) } catch (error) {
        if (error.line === undefined) throw error
        throw new Error(`harness: "${connector}" has no pin on no net left for ${names[error.line]}`)
    }
    return routes.map((r, i) => {
        const line = names[i], on = Object.keys(lines[line])
        const boards = r.order.map(j => on[j]), at = r.order.map(j => ats[i][j])
        return {line, connector, pin: pins[r.pin].num, boards, leadBoard: on[r.board], lead: r.lead, segments: segments(boards, at)}
    })
}

// The harness's wires cut: each its straight length with the slack (times factor, plus margin), a lead the service
// length on top; and each line as one wire through its boards instead: its cut, its ends stripped by half the margin,
// and where its insulation is opened at each board between
const withCuts = (wires, factor, margin, service) => {
    const cut = s => s * factor + margin
    for (const l of wires) {
        for (const s of l.segments) s.cut = cut(s.straight)
        if (l.lead !== undefined) l.leadCut = cut(l.lead) + service
        let at = margin / 2
        l.wire = {cut: cut(l.segments.reduce((s, g) => s + g.straight, 0)),
            opened: l.segments.slice(0, -1).map(g => at += g.straight * factor)}
    }
    return wires
}

// One pcb's harness. results: ergogen's (debug) results, the cases skipped or not; spec as above.
const harness = exports.harness = (results, pcbName, spec = {}) => {
    const pcb = results.pcbs[pcbName]
    const top = results.units.boardTop ?? 0
    const lineRe = new RegExp(spec.lines || '^(row|col)')
    const atRe = spec.at && new RegExp(spec.at)
    const connectors = new Set(Object.keys(spec.leads || {}))
    const [factor, margin] = spec.slack || [1.5, 10]
    const service = spec.service || 0
    const {footprints, pointOf, boardOf, in3d, padAt} = placedFootprints(pcb, top)
    const boards = boardsOf(pcb, top)
    // each line's boards: the middle of its pads on each (a key's board known by its switch's point first: its other
    // parts' points are moved from it), not counting the leads' connectors, whose pins are where the leads end
    for (const f of footprints) if (/^SW\d+$/.test(f.ref)) boards.know(boardOf(f), pointOf[f.ref])
    const lines = {}
    for (const f of footprints.filter(g => !connectors.has(g.ref) && (!atRe || atRe.test(g.ref)))) for (const pad of f.pads) {
        if (!pad.net || !lineRe.test(pad.net)) continue
        const board = boardOf(f)
        boards.know(board, pointOf[f.ref])
        const line = lines[pad.net] = lines[pad.net] || {}
        ;(line[board] = line[board] || []).push(padAt(f, pad))
    }
    const taken = new Set(), wires = []
    for (const [connector, netRe] of Object.entries(spec.leads || {})) {
        const f = footprints.find(g => g.ref === connector)
        if (!f) throw new Error(`harness: no footprint "${connector}" on pcb "${pcbName}"`)
        for (const lead of leadsOf(f, netRe, lines, taken, {spec, lineRe, in3d, padAt, segments: boards.segments})) {
            taken.add(lead.line)
            wires.push(lead)
        }
    }
    // the other lines on more than one board: their chains, the shortest path through their boards
    for (const line of Object.keys(lines).filter(n => !taken.has(n) && Object.keys(lines[n]).length > 1).sort()) {
        const names = Object.keys(lines[line]), at = names.map(b => mid(lines[line][b]))
        const {order} = shortestPath(names.length, (i, j) => dist(at[i], at[j]), () => 0)
        const chain = order.map(i => names[i])
        wires.push({line, boards: chain, segments: boards.segments(chain, order.map(i => at[i]))})
    }
    return withCuts(wires, factor, margin, service)
}

exports._internals = {shortestPath, assign, route, pinsOf, pinRule}

// the tables, as Markdown
const f0 = v => v.toFixed(0), f1 = v => v.toFixed(1)
exports.markdown = (pcbName, table) => {
    const rows = [`### ${pcbName}`, '', '| line | wire | from | to | straight (mm) | cut (mm) | angle (°) | edge gap (mm) |', '|---|---|---|---|---|---|---|---|']
    let wires = 0, straight = 0, cutTotal = 0
    for (const l of table) {
        l.segments.forEach((s, k) => {
            rows.push(`| ${l.line} | ${k + 1} | ${s.from} | ${s.to} | ${f1(s.straight)} | ${f0(s.cut)} | ${f1(s.angle)} | ${f1(s.gap)} |`)
            wires++; straight += s.straight; cutTotal += s.cut
        })
        if (l.lead !== undefined) {
            rows.push(`| ${l.line} | lead | ${l.leadBoard} | ${l.connector} pin ${l.pin} | ${f1(l.lead)} | ${f0(l.leadCut)} | | |`)
            wires++; straight += l.lead; cutTotal += l.leadCut
        }
    }
    rows.push('', `${wires} wires, ${f0(straight)} mm straight, ${f0(cutTotal)} mm cut; the longest lead ` +
        (table.filter(l => l.lead !== undefined).sort((a, b) => b.lead - a.lead).map(l => `${l.line} ${f0(l.lead)} mm`)[0] || 'none'))
    rows.push('', '| line | one wire through | cut (mm) | opened at (mm from its first end) | lead cut (mm) |', '|---|---|---|---|---|')
    for (const l of table) rows.push(`| ${l.line} | ${l.boards.join(', ')} | ${l.segments.length ? f0(l.wire.cut) : ''} | ` +
        `${l.wire.opened.map(f0).join(', ')} | ${l.leadCut === undefined ? '' : f0(l.leadCut)} |`)
    return rows.join('\n')
}

if (require.main === module) {
    const fs = require('fs')
    const ergogen = require('./ergogen')
    ;(async () => {
        const raw = fs.readFileSync(process.argv[2], 'utf8')
        const quiet = console.warn
        console.warn = () => {}
        const results = await ergogen.process(raw, true, () => {}, {tolerant: true, skip: ['cases']})
        console.warn = quiet
        const spec = process.argv[3] ? yaml.load(fs.readFileSync(process.argv[3], 'utf8')) : (results.config.harness || {})
        for (const name of spec.pcb ? [spec.pcb].flat() : Object.keys(results.pcbs)) {
            console.log(exports.markdown(name, harness(results, name, spec)) + '\n')
        }
    })().catch(e => { console.error(e.stack); process.exit(1) })
}
