import { CalendarDays, Check, Clock3, Send } from 'lucide-react'
import { Button, Segmented, Stage, type Act } from 'stageshow'
import './schedule.css'

type State = { view: 'when' | 'review' | 'scheduled', picked: boolean, leaving?: boolean }
const initial: State = { view: 'when', picked: false }
const poster: State = { view: 'scheduled', picked: true }
async function script(a: Act<State>) {
  await a.wait(950)
  await a.click({ at: 'tomorrow', x:.86, y:.82 })
  await a.set({ picked: true })
  a.mark('time')
  await a.wait(1600)
  await a.click({ at: 'review', x:.91, y:.78 })
  await a.set({ leaving: true })
  await a.wait(170)
  await a.set({ view: 'review', leaving:false })
  a.mark('review')
  await a.wait(1850)
  await a.click({ at: 'confirm', x:.91, y:.78 })
  await a.set(poster)
  a.mark('scheduled')
}

export default function Schedule() {
  return <Stage<State> width={416} height={248} initial={initial} poster={poster} script={script}
    play="once" cursor={{at:{at:'header', x:.24, y:.7}, idle:600}} className="schedule"
    tokens={{'--ss-font':'Geist, sans-serif','--ss-accent':'#ff601f','--ss-row':'30px'}}>
    {s => <>
      <div data-target="header" className="header">
        <span><Send size={15}/> Winter launch</span>
        <span className={s.view === 'scheduled' ? 'done' : 'draft'}>
          {s.view === 'scheduled' ? <><Check size={14}/> Scheduled</> : 'Draft'}
        </span>
      </div>
      <div key={s.view === 'when' ? 'compose' : 'summary'} className={s.leaving ? 'body leaving' : 'body'}>
        {s.view === 'when' ? <>
          <div className="line"><strong>When</strong>
            <Segmented items={['Now','Schedule','Gradual']} value={1} />
          </div>
          <div className="field"><CalendarDays size={16}/><span key={String(s.picked)} className="value">{s.picked ? 'Tomorrow 9am' : 'Send at'}</span></div>
          <div className="choices">
            <Button size="small" variant={s.picked ? 'secondary' : 'tertiary'} data-target="tomorrow" data-cursor="pointer">Tomorrow 9am</Button>
            <Button size="small" variant="tertiary">Monday 9am</Button>
            <Button size="small" variant="tertiary">In 1 hour</Button>
          </div>
          <div className="line">
            <span key={String(s.picked)} className="time">{s.picked && <><Clock3 size={14}/> Fri, Dec 18 · 09:00 UTC</>}</span>
            <Button size="large" variant="primary" data-target="review" data-cursor="pointer" data-inactive={!s.picked || undefined}>Review &amp; send</Button>
          </div>
        </> : <>
          <strong key={s.view} className="value">{s.view === 'review' ? 'Review broadcast' : 'Delivery details'}</strong>
          <div className="line"><span>Audience</span>Product beta · 180 contacts</div>
          <div className="line"><span>From</span>news@example.com</div>
          <div className="line"><span>Starts</span>Fri, Dec 18 · 09:00 UTC</div>
          <div className="line">
            {s.view === 'review' ? <><span>All checks passed</span>
              <Button variant="primary" size="large" icon={<CalendarDays size={14}/>} data-target="confirm" data-cursor="pointer">Schedule</Button></>
              : <span className="success">Edits save automatically until delivery starts.</span>}
          </div>
        </>}
      </div>
    </>}
  </Stage>
}
