import fs from 'node:fs/promises';
import {run} from './repack-brand-textures.mjs';
const [config,output,module,pin]=process.argv.slice(2);
if(process.argv.length!==6)throw Error('USAGE_CONFIG_OUTPUT_MODULE_PIN');
const row=JSON.parse(await fs.readFile(config));
if(row.source_id!=='fridge-combi'||row.input_sha256!=='e3021f8254c10e6e8d3b6042105e7da81e57097f09a79881a1ae15c9be1b69b5'||row.images.length!==1||row.images[0].index!==0||!row.receipt_metadata||row.receipt_metadata.modification!=='fridge-magnet remnant removed from texture'||row.receipt_metadata.licence!=='CC BY 2.0'||row.receipt_metadata.author!=='kellinahandbasket'||row.receipt_metadata.licence_url!=='https://creativecommons.org/licenses/by/2.0/')throw Error('A05B_EXPLICIT_COHORT_AND_PROVENANCE');
await run(config,output,module,pin);
