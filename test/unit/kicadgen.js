const path = require('path')
const ergogen = require('../../src/ergogen')

// a footprint with the switch's 14 mm courtyard, served as GitHub would (stubbed)
const KEY_MOD = `(footprint "key"
  (fp_rect (start -7 -7) (end 7 7) (stroke (width 0.05) (type default)) (fill no) (layer "F.CrtYd"))
)`

// A Generate sends kicadgen, for each pcb, the points it draws the matrix from, the pcb's name, the config's text and
// that pcb but its preview board: not the rest of the results, which went whole before (every pcb's preview board,
// the zips made before)
describe('KiCad projects', function() {

    this.timeout(20000)
    const sent = []
    beforeEach(function() {
        sent.length = 0
        // every copy of axios ergogen's modules load (one, unless they resolve it apart)
        const copies = new Set(['src', 'src/kicad'].map(from => require(require.resolve('axios', {paths: [path.join(__dirname, '..', '..', from)]}))))
        for (const axios of copies) {
            sinon.stub(axios, 'get').callsFake(async url => {
                if (/\/commits\/main/.test(url)) return {data: 'c'.repeat(40)}
                if (/\/git\/trees\//.test(url)) return {data: {truncated: false, tree: [{path: 'key.kicad_mod', type: 'blob', sha: 'd'.repeat(40)}]}}
                if (/raw\.githubusercontent\.com\/.*key\.kicad_mod$/.test(url)) return {data: KEY_MOD}
                throw new Error(`unexpected request ${url}`)
            })
            // kicadgen: a zip of the pcb's name
            sinon.stub(axios, 'post').callsFake(async (url, data) => {
                sent.push(JSON.parse(JSON.stringify(data)))
                return {data: Buffer.from(`zip of ${data.pcb.name}`)}
            })
        }
        sinon.stub(console, 'log')
    })

    // two keys and their mirror, a board on each half
    const config = {
        points: {zones: {matrix: {columns: {a: {}, b: {}}, rows: {home: {}}}}, mirror: {ref: 'matrix_b_home', distance: 40}},
        outlines: {board: [{what: 'rectangle', where: true, size: [18, 18]}]},
        pcbs: {
            right: {outlines: {main: {outline: 'board'}}, footprints: {keys: {what: {github: {repo: 'test/kicadgen', file: 'key.kicad_mod'}}, where: '/^matrix_/'}}},
            left: {mirror: {from: 'right'}},
        },
        is_preview: false,
        raw: 'the config as typed',
    }

    it('sends kicadgen each pcb but its preview board, with the points and the config text', async function() {
        const results = await ergogen.process(config, true, () => {}, {skip: ['cases']})
        sent.map(input => input.pcb).should.deep.equal([{name: 'right'}, {name: 'left'}])
        for (const input of sent) {
            const name = input.pcb.name
            Object.keys(input).should.have.members(['points', 'pcb', 'results'])
            Object.keys(input.results).should.have.members(['raw', 'pcbs'])
            input.results.raw.should.equal('the config as typed')
            Object.keys(input.results.pcbs).should.deep.equal([name])
            // the pcb as made, but its preview board
            results.pcbs[name].preview.kicad_pcb.should.be.a('string')
            const {preview, ...pcb} = results.pcbs[name]
            input.results.pcbs[name].should.deep.equal(JSON.parse(JSON.stringify(pcb)))
            // each half's two keys (the mirrored ones named as the others)
            Object.keys(input.points).should.have.members(['matrix_a_home', 'matrix_b_home'])
        }
        results.kicad.should.deep.equal({
            right: Buffer.from('zip of right').toString('base64'),
            left: Buffer.from('zip of left').toString('base64'),
        })
    })
})
