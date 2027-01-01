const path = require('path')
const ergogen = require('../../src/ergogen')

// What ergogen downloads again when a repo's main branch moves to another commit (kicad/github_fetcher.js checkRepo):
// the files the commit changed, from that commit, and nothing else; the raw, parsed and preview copies of them all go.
// GitHub is stubbed, and each request it gets noted.
describe('GitHub cache', function() {

    this.timeout(20000)

    const C1 = '1'.repeat(40), C2 = '2'.repeat(40), C3 = '3'.repeat(40)
    // a footprint whose courtyard is a square of that half side
    const square = half => `(footprint "f" (layer "F.Cu")
  (fp_rect (start -${half} -${half}) (end ${half} ${half}) (stroke (width 0.05) (type default)) (fill no) (layer "F.CrtYd"))
)`
    // the repo at each commit, {file: [blob id, text]}; C3's file list is too long for GitHub to give
    const repo = 'test-moved/lib'
    const commits = {
        [C1]: {'a.kicad_mod': ['a1', square(2)], 'b.kicad_mod': ['b1', square(3)]},
        [C2]: {'a.kicad_mod': ['a2', square(4)], 'b.kicad_mod': ['b1', square(3)]},
        [C3]: {'a.kicad_mod': ['a2', square(4)], 'b.kicad_mod': ['b1', square(3)]},
    }
    let head, asked
    beforeEach(function() {
        head = C1
        asked = []
        sinon.stub(console, 'log')
        sinon.stub(console, 'warn')
        sinon.stub(console, 'error')
        const copies = new Set(['src', 'src/kicad'].map(from => require(require.resolve('axios', {paths: [path.join(__dirname, '..', '..', from)]}))))
        for (const axios of copies) {
            sinon.stub(axios, 'get').callsFake(async url => {
                asked.push(url.replace(`https://api.github.com/repos/${repo}/`, 'api ').replace(`https://raw.githubusercontent.com/${repo}/`, 'raw '))
                if (url === `https://api.github.com/repos/${repo}/commits/main`) return {data: head}
                const tree = url.match(/\/git\/trees\/(\w+)\?recursive=1$/)
                if (tree) return {data: {truncated: tree[1] === C3,
                    tree: Object.entries(commits[tree[1]]).map(([file, [sha]]) => ({path: file, type: 'blob', sha}))}}
                const raw = url.match(/^https:\/\/raw\.githubusercontent\.com\/test-moved\/lib\/(\w+)\/(.+)$/)
                if (raw) return {data: commits[raw[1]][raw[2]][1]}
                throw new Error(`unexpected request ${url}`)
            })
        }
    })

    // a key with footprints a and b, and a case cut by them: the footprints are read for the preview board and, parsed,
    // for the cuts
    const config = {
        points: {zones: {matrix: {columns: {c: {}}, rows: {r: {}}}}},
        outlines: {board: [{what: 'rectangle', where: true, size: [40, 40]}]},
        pcbs: {p: {outlines: {main: {outline: 'board'}}, footprints: Object.fromEntries(['a', 'b'].map(f =>
            [f, {what: {github: {repo, file: `${f}.kicad_mod`}}, where: 'matrix_c_r'}]))}},
        cases: {plate: [{what: 'pcb', name: '/^p\\.footprints\\./', extrude: 1}]},
    }
    // what GitHub was asked in a run (in order; the downloads, made at once, sorted), the courtyards' half sides on the
    // preview board and the cuts' widths
    const run = async () => {
        asked = []
        const results = await ergogen.process(config, true, () => {}, {tolerant: true})
        results.errors.should.deep.equal({})
        const halves = text => [...text.matchAll(/\(fp_rect\s*\(start -(\d+)/g)].map(m => Number(m[1]))
        const cuts = results.cases.plate.parts[0].outline.models
        return {
            asked: [...asked.filter(a => a.startsWith('api')), ...asked.filter(a => a.startsWith('raw')).sort()],
            preview: halves(results.pcbs.p.preview.kicad_pcb),
            cuts: Object.values(cuts).map(cut => cut.paths.ShapeLine1.end[0] - cut.paths.ShapeLine1.origin[0]),
        }
    }

    it('downloads again the files a new commit changed, from it, once it looks again 5 minutes on', async function() {
        const clock = sinon.useFakeTimers({now: Date.now(), toFake: ['Date']})
        try {
            ;(await run()).should.deep.equal({asked: ['api commits/main', `api git/trees/${C1}?recursive=1`,
                `raw ${C1}/a.kicad_mod`, `raw ${C1}/b.kicad_mod`], preview: [2, 3], cuts: [4, 6]})
            // within the 5 minutes a check is good for, GitHub is not asked again
            head = C2
            ;(await run()).should.deep.equal({asked: [], preview: [2, 3], cuts: [4, 6]})
            // then the new commit's changed file is downloaded from it, the unchanged one not
            clock.tick(5 * 60 * 1000)
            ;(await run()).should.deep.equal({asked: ['api commits/main', `api git/trees/${C2}?recursive=1`,
                `raw ${C2}/a.kicad_mod`], preview: [4, 3], cuts: [8, 6]})
            // the same commit: nothing is listed or downloaded
            clock.tick(5 * 60 * 1000)
            ;(await run()).should.deep.equal({asked: ['api commits/main'], preview: [4, 3], cuts: [8, 6]})
            // a commit whose files GitHub does not list: every file of the repo is downloaded again, from it, and so again
            // at the next commit, as the files of this one are not known
            head = C3
            clock.tick(5 * 60 * 1000)
            ;(await run()).should.deep.equal({asked: ['api commits/main', `api git/trees/${C3}?recursive=1`,
                `raw ${C3}/a.kicad_mod`, `raw ${C3}/b.kicad_mod`], preview: [4, 3], cuts: [8, 6]})
            head = C2
            clock.tick(5 * 60 * 1000)
            ;(await run()).should.deep.equal({asked: ['api commits/main', `api git/trees/${C2}?recursive=1`,
                `raw ${C2}/a.kicad_mod`, `raw ${C2}/b.kicad_mod`], preview: [4, 3], cuts: [8, 6]})
        } finally {
            clock.restore()
        }
    })
})
