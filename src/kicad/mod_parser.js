// A KiCad file (.kicad_mod, .kicad_pcb) read into plain objects, the way shape_converter.js and pcb_extractor.js use
// them: each (key …) becomes a key of its parent, its value parsed by what the key is (coordinates, a size, layers, a
// property …); a key that comes again becomes a list. Text inside quotes is taken as it is.

module.exports = { parseContent };

function parseContent(content) {
    const result = {};

    // the lists open around the text read so far, as the objects they are read into
    const contentObjStack = [result];
    let currentContent = '';
    let curObj = result;
    let inString = false;

    for (let i = 0; i < content.length; i++) {
        const char = content[i];
        if (inString) {
            currentContent += char;
            if (char == '"') {
                inString = false;
            }
        } else {
            if (char === '(') {
                if (currentContent.trim()) {
                    const section  = parseSection(currentContent);
                    if (section) {
                        const {key, data} = section;
                        if (typeof data === 'object' && data !== null) {
                            contentObjStack.push(data);
                            updateOrAppendToKey(curObj, key, data);
                            curObj = data;
                        } else {
                            updateOrAppendToKey(curObj, key, data);
                        }
                    }
                } 
                currentContent = '';
            } else if (char === ')') {
                if (currentContent.trim()) {
                    const section  = parseSection(currentContent);
                    if (section) {
                        let {key, data} = section;
                        updateOrAppendToKey(curObj, key, data);
                    }
                } else if (contentObjStack.length > 0) {
                    contentObjStack.pop();  // the list that just closed
                    curObj = contentObjStack.length > 0 ? contentObjStack[contentObjStack.length - 1] : result;
                }
                currentContent = '';
            } else {
                currentContent += char;
                if (char == '"') {
                    inString = true;
                }
            }
        }
    };

    return result;
}


// What a (key …) list's own text holds, read by its key (from the text and its words); a key not here holds its text
// after the key, or an empty object when there is none
const readNumber = (section, words) => parseFloat(words[1])
const readWord = (section, words) => words[1]
const READERS = new Map(Object.entries({
    start: parseCoordinates, end: parseCoordinates, at: parseCoordinates, center: parseCoordinates, xy: parseCoordinates,
    mid: parseCoordinates,
    size: parseSize,
    xyz: parseXyz,
    layer: parseLayers, layers: parseLayers,
    property: readProperty, fp_text: readProperty,
    footprint: (section, words) => ({name: words.length >= 3 ? `${words[1]}:${words[2]}` : words[1] || ''}),
    roundrect_rratio: readNumber, thickness: readNumber, width: readNumber,
    version: readWord, hide: readWord, generator: readWord, generator_version: readWord, type: readWord, uuid: readWord,
    model: (section, words) => ({file: words[1]}),
    pad: (section, words) => words.length == 4 ? {number: words[1], type: words[2], shape: words[3]}
        : words.length == 3 ? {type: words[1], shape: words[2]} : {},
}))

// One (key …) list's own text, without the lists inside it: its key and what it holds
function parseSection(section) {
    const words = section.match(/\b[\w-./]+\b/g);
    if (!words) return null;
    const key = words[0];
    const read = READERS.get(key);
    if (read) return { key, data: read(section, words) };
    return { key, data: section.substr(key.length + 1).trim() || {} };
}

function parseCoordinates(section) {
    const matches = section.match(/-?\d+(\.\d+)?/g);
    return {
        x: parseFloat(matches[0]),
        y: parseFloat(matches[1]),
        angle: matches[2] ? parseFloat(matches[2]) : undefined
    };
}

function parseSize(section) {
    const matches = section.match(/-?\d+(\.\d+)?/g);
    return {
        w: parseFloat(matches[0]),
        h: parseFloat(matches[1]),
    };
}

function parseXyz(section) {
    const matches = section.match(/-?\d+(\.\d+)?/g);
    return {
        x: parseFloat(matches[0]),
        y: parseFloat(matches[1]),
        z: matches[2] ? parseFloat(matches[2]) : undefined
    };
}

function parseLayers(section) {
     const regex = /(\*\.\w+)|"([^"]+)"/g;

    const matches = [];
    let match;
    while ((match = regex.exec(section)) !== null) {
        if (match[1]) {
            // *.Cu, *.Mask: every layer of that kind
            matches.push(match[1]);
        } else if (match[2]) {
            // "F.Cu", "F.Paste", "F.Mask": one layer
            matches.push(match[2]);
        }
    }

    if (matches.length > 1) {
        return matches;
    } else {
        return matches[0];
    }
}

// a key seen once is a value, seen again a list of them
function updateOrAppendToKey(curObj, key, data) {
    if (curObj.hasOwnProperty(key)) {
        if (!Array.isArray(curObj[key])) {
            let tmp = curObj[key];
            curObj[key] = [];
            curObj[key].push(tmp);
        }
        curObj[key].push(data);
    } else {
        curObj[key] = data;
    }
}

// a (property "Name" "value") or (fp_text "name" "value") as {Name: value}, or an empty object
function readProperty(section) {
    const data = {};
    const result = extractProperty(section);
    if (result && result.property) {
        data[result.property] = result.value;
    }
    return data;
}

// a (property "Name" "value") or (fp_text "name" "value")'s name and value, its spaces squeezed
function extractProperty(input) {
    const match = input.match(/"([\w\s]+)"\s+"([^"]*)"/); 
    if (!match) {
        return null; 
    }

    const property = match[1].trim(); 
    const value = match[2]
        .split(/\s+/) 
        .filter(v => v.length > 0) 
        .join(' '); 

    return { property, value }; // an empty value too
}
