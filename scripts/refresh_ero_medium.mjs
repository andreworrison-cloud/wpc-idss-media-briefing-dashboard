import {readFileSync} from 'node:fs';
import {collectMedium,mergeMedium} from './ero-medium.mjs';
const board=JSON.parse(readFileSync(0,'utf8'));
const source=await collectMedium();
console.error('Medium range sources:',source.days.map(d=>'D'+d.day+' '+d.status+' '+(d.record?.issued||'')).join('; '));
process.stdout.write(JSON.stringify(mergeMedium(board,source)));
