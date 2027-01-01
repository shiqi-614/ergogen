// The keys' matrix as KicadGen draws it into the schematic (layout2schematic): one switch SW<index> and one diode
// D<index> per point, the point's last footprint whose name starts with "key" / "diode", their pads on the point's
// row and column nets. Every other footprint is left out of the schematic: its pads are on the nets its entry names.

// The part a footprint entry's name makes in the schematic: 'SW' (a switch), 'D' (a diode) or null (none)
const role = name => name.startsWith('key') ? 'SW' : name.startsWith('diode') ? 'D' : null

// A point's row and column nets: row_net / column_net if the config sets them, else the row's / column's name
// (KicadGen's utils.get_zone_row_column_net)
const matrixNets = meta => ({
    row: 'row_net' in meta ? meta.row_net : meta.row_name,
    column: 'column_net' in meta ? meta.column_net : meta.column_name,
})

module.exports = { role, matrixNets }
