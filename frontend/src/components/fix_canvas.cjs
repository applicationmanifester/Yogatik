const fs = require('fs');
const p = 'C:\\Users\\bharg_4mtuttl\\Desktop\\BGK_Applications\\AI ChatBot\\frontend\\src\\components\\CollaborativeCanvas.jsx';
let c = fs.readFileSync(p, 'utf8');
const lines = c.split('\n');
for (let i = 0; i < lines.length; i++) {
  if (lines[i].trim() === ')') {
    console.log('Line', i + 1, 'is standalone ); removing');
    lines.splice(i, 1);
    break;
  }
}
fs.writeFileSync(p, lines.join('\n'));
console.log('Done');
