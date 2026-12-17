import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
const skill = resolve(process.env.STAGESHOW || homedir() + '/.agents/skills/stageshow')
const require = createRequire(skill + '/package.json')
const { chromium } = require('playwright-core')
const { buildSync } = require('esbuild')
const [html, directory] = process.argv.slice(2)
mkdirSync(directory,{recursive:true})
const browser = await chromium.launch(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:'chrome'})
try {
  const page = await browser.newPage({viewport:{width:416,height:248},deviceScaleFactor:2})
  page.on('pageerror',e=>console.error(e.message))
  const clock = buildSync({stdin:{contents:"import {installVirtualClock} from './kit/clock'; installVirtualClock({fps:30})",resolveDir:skill},write:false,bundle:true})
  await page.addInitScript({content:clock.outputFiles[0].text})
  await page.goto(pathToFileURL(resolve(html)).href)
  await page.waitForSelector('.ss-stage',{state:'attached',timeout:3000})
  await page.evaluate(async()=>{await document.fonts.ready; await window.__stageshow.clock.settle()})
  let end
  for (let i=0;i<390;i++) {
    const mark = await page.evaluate(async()=>{
      await window.__stageshow.clock.step()
      return document.querySelector('[data-mark]')?.dataset.mark
    })
    if (mark === 'scheduled' && !end) end=i+48
    await page.screenshot({path:resolve(directory,String(i).padStart(3,'0')+'.png')})
    if (end===i) break
  }
  if (!end || end>=390) throw Error('Schedule did not finish')
  console.log(end+1, 'frames')
} finally { await browser.close() }
