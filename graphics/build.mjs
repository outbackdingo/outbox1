import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { writeFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.', import.meta.url))
const skill = resolve(process.env.STAGESHOW || homedir() + '/.agents/skills/stageshow')
const require = createRequire(skill + '/package.json')
const { buildSync } = require('esbuild')
const options = { bundle:true, minify:true, nodePaths:[skill+'/node_modules'], write:false }
if (process.argv[2] === 'press') {
  const anatomy = resolve(process.env.ANATOMY || homedir() + '/.agents/skills/anatomy')
  const out = buildSync({ ...options, entryPoints:[dir+'press.js'], alias:{'iso-kit':anatomy+'/kit/iso-kit.mjs'},
    banner:{js:'/*!\n'+readFileSync(anatomy+'/LICENSE','utf8')+'*/'} })
  writeFileSync(dir+'../site/assets/press.js',out.outputFiles[0].contents)
} else {
  const scene = process.argv[2] === 'gold' ? skill+'/examples/share' : './Schedule'
  const out = buildSync({ ...options, stdin:{contents:`
    import {createRoot} from 'react-dom/client'
    import Scene from '${scene}'
    createRoot(document.getElementById('example')).render(<Scene />)
  `,loader:'tsx',resolveDir:dir}, alias:{react:skill+'/node_modules/react','react-dom':skill+'/node_modules/react-dom',stageshow:skill+'/kit'}, jsx:'automatic',
  outfile:'scene.js', define:{"import.meta.url":"document.baseURI",'process.env.NODE_ENV':'"production"' } })
  const source = ext => out.outputFiles.find(f=>f.path.endsWith(ext)).text
  const font = readFileSync(dir+'../site/assets/geist.woff2','base64')
  writeFileSync(process.argv[3],`<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><style>
    @font-face{font-family:Geist;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    body{margin:0}#example{max-width:480px}
    ${source('.css')}</style><div id="example"></div><script>${source('.js').replaceAll('</script','<\\/script')}</script>`)
}
