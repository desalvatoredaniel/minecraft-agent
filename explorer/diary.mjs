// Only use entries from the public event projection. The diary is downstream
// of play. Nothing here feeds the action network, goal picker or researcher.
const number = n => n.toLocaleString('en-US')
const times = n => n === 1 ? 'once' : n === 2 ? 'twice' : number(n) + ' times'
const ordinal = n => ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'][n - 1]
const step = event => 'step ' + number(event.step)
const label = event => event.label.replaceAll('_', ' ')
const pick = (options, salt) => options[salt % options.length]
const quoted = event => '“' + event.name + '”'
const contrary = 'Contradicted prediction'

// The recorded tick belongs to the start of an attempt. A final death can
// fall between clock updates, so do not claim the exact time of death.
function beforeDawn(losses, goals, recoveries, review) {
  const last = losses.at(-1)
  if (!last || last.step !== review.step || last.tick < 23000 || last.tick >= 24000) return
  const minute = Math.floor(last.tick * 60 / 1000) - 1380
  const title = minute === 59 ? 'One minute to dawn' : (60 - minute) + ' minutes to dawn'
  const time = '5:' + String(minute).padStart(2, '0') + ' AM'
  const goal = goals.findLast(g => g.step < last.step && g.tick >= 13000 && /^Can I stay alive for \d+ steps at night\?$/.test(g.name))
  const recovery = recoveries.findLast(r => r.step < last.step && r.step + 12 >= last.step && r.step > (losses.at(-2)?.step ?? 0))
  const lead = (goal ? 'I asked myself, ' + quoted(goal) + ' I reached that goal at ' + step(goal) + '. ' : '') +
    'My clock read ' + time + ' when I started ' + step(last) + '. ' +
    (ordinal(losses.length) ? 'That attempt ended in my ' + ordinal(losses.length) + ' death of the day.' :
      'It was the last of my ' + number(losses.length) + ' deaths today.')
  const streak = /^Pip completed (3|6) stable actions/.exec(recovery?.detail)
  if (!streak) return {title, lead, goal, next: 'What could I try differently in the last hour before dawn?'}
  const steps = streak[1] === '3' ? 'three' : 'six'
  const gap = last.step - recovery.step
  const finding = 'At ' + step(recovery) + ' I’d gone ' + steps + ' actions without another hit. ' +
    (gap === 1 ? 'I had just one step left.' : 'I had only ' + (gap === 2 ? 'two' : gap) + ' steps left.') +
    ' I keep thinking about how safe those ' + steps + ' actions looked in my notes.'
  return {title, lead, finding, goal, recovery,
    next: 'When I go ' + steps + ' actions without another hit, how often do I get through the next ' + steps + '?'}
}

// Compare the occupied cells, keeping their relative positions. Only an
// observed output in both grids can support a claim that a pattern carried over.
export function layoutMemory() {
  const small = new Map()
  return events => {
    let echo
    for (const event of events) {
      if (event.type !== 'craft' || !event.grid) continue
      const width = Math.sqrt(event.grid.length)
      const cells = event.grid.flatMap((item, i) => item ? [[i % width, Math.floor(i / width), item]] : [])
      const left = Math.min(...cells.map(c => c[0])), top = Math.min(...cells.map(c => c[1]))
      const signature = JSON.stringify([event.name, cells.map(([x, y, item]) => [x - left, y - top, item])])
      if (width === 2 && !small.has(signature)) small.set(signature, event)
      const earlier = small.get(signature)
      if (width === 3 && earlier?.day < event.day && !echo) echo = {earlier, event}
    }
    return echo
  }
}

// Match a question and the kind and size of measurement. An identical
// question does not imply that the terrain or other conditions were identical.
function measurement(event) {
  if (event.topic === 'Pickup test') {
    if (event.detail === 'I collected the matching item.') return {result: true, text: 'I picked it up'}
    if (event.detail === 'I saw no matching pickup.') return {result: false, text: 'I didn’t see a matching pickup'}
    return
  }
  if (event.topic === 'Movement test') {
    const averages = [...event.detail.matchAll(/(Walk|Jump|Swim) — (\d+(?:\.\d+)?) blocks on average over (\d+) (?:try|tries)\./g)]
    if (averages.length !== 2) return
    const [[, first, a, trials], [, second, b, others]] = averages
    if (trials !== others || Number(trials) < 2 || first === second || +a === +b) return
    const action = name => ({Walk: 'walking', Jump: 'jumping', Swim: 'swimming'})[name]
    const distance = blocks => blocks + (Number(blocks) === 1 ? ' block' : ' blocks')
    const winner = +a > +b ? first : second
    return {size: [first, second].sort().join('/') + '/' + trials, result: winner,
      text: 'I went farther by ' + action(winner) + ' (' + distance(a) + ' ' + action(first) + ' and ' + distance(b) +
        ' ' + action(second) + ' on average over ' + trials + ' tries each)'}
  }
  const match = /^(?:The target changed on |I saw a placement on )?(\d+) of (\d+) /.exec(event.detail)
  if (!match || +match[2] < 2 || +match[1] > +match[2]) return
  const subject = {'Interaction': 'I saw a change', 'Surface test': 'the surface changed',
    'Placement test': 'I saw a placement', 'Exploration': 'I saw a new area or label', 'Crafting test': 'I got an item'}[event.topic]
  if (!subject) return
  const [, hits, total] = match
  return {size: total, result: +hits > 0, text: subject + ' on ' + hits + ' of ' + total + ' tries'}
}

function differentResults(history, studies) {
  const last = new Map()
  let best
  // Prefer a concrete interaction to a distance comparison. A repeat test
  // can refer to different underlying actions so its wording is insufficient.
  for (const event of [...history, ...studies]) {
    const measured = measurement(event)
    if (!measured) continue
    const key = JSON.stringify([event.name, event.topic, measured.size])
    const earlier = last.get(key)
    last.set(key, {event, ...measured})
    if (!earlier || measured.result === earlier.result || event.day !== studies[0]?.day || event.step <= earlier.event.step) continue
    const score = (event.topic === 'Movement test' ? 0 : 2) + Number(event.day !== earlier.event.day)
    if (best && best.score > score) continue
    const then = event.day === earlier.event.day ? 'At ' : 'On Day ' + earlier.event.day + ', at '
    const lead = 'I came back to a question. ' + quoted(event) + ' ' + then + step(earlier.event) + ', ' + earlier.text + '.'
    const finding = 'At ' + step(event) + ', ' + measured.text + '. I asked the same question both times. I still need to find out what else changed.'
    best = {earlier: earlier.event, event, lead, finding, score}
  }
  return best
}

function experiment(studies, salt, subject, lastTopic) {
  // Prefer something the entry is about, then rotate among kinds of evidence.
  const unexpected = studies.filter(e => e.verdict === contrary)
  const pool = unexpected.length ? unexpected : studies
  const related = subject && pool.filter(e => e.name.toLowerCase().includes(subject))
  const candidates = related?.length ? related : pool
  const topics = [...new Set(candidates.map(e => e.topic))]
  const topic = pick(topics.length > 1 ? topics.filter(t => t !== lastTopic) : topics, salt)
  const result = pick(candidates.filter(e => e.topic === topic), salt + 17)
  const match = /^(\d+) of (\d+) replications matched/.exec(result.detail)
  let finding
  if (match) {
    const [, hits, total] = match.map(Number)
    finding = !hits ? 'I went looking for an earlier result. I tried ' + times(total) + ' and never got the same answer.' :
      hits === total ? 'I went back to check an earlier result. I got the same answer ' + times(total) + ' in a row.' :
        'I went back to check an earlier result. I got it again ' + times(hits) + ' in ' + total + ' tries.'
  } else {
    const question = pick(['I asked, ', 'One of my questions was ', 'I tried to answer this one. '], salt)
    const effect = /^(\d+) of (\d+) trials had a measurable effect\.$/.exec(result.detail)
    const detail = effect && effect[2] === '2' ?
      ['I tried twice and saw no change.', 'I saw a change on one of my two tries.', 'I saw a change both times I tried.'][Number(effect[1])] : null
    finding = question + quoted(result) + ' ' + (detail || result.detail)
  }
  const caveat = result.verdict !== contrary ? '' : pick([' I’d guessed wrong.',
    ' That went against my prediction.', ' I’ll need to rethink that guess.'], salt + 1)
  return {result, finding: finding + caveat}
}

export function reflect(events, receipt = {}, previous = undefined) {
  const review = events.at(-1)
  if (!events.length || review?.type !== 'review' || events[0].type !== 'sunrise') return null
  const {day} = review
  const byType = type => events.filter(e => e.type === type)
  const sightings = byType('discovery'), studies = byType('study'), crafts = byType('craft')
  const losses = events.filter(e => e.name === 'Pip died')
  const earned = events.filter(e => e.topic === 'Goal reached')
  const stopped = events.filter(e => e.topic === 'Goal set aside')
  const changes = byType('recover')
  const night = events.find(e => e.type === 'night' && e.name === 'Survived night ' + day)
  const survived = !!night || receipt.survived === day
  const counts = {discoveries: sightings.length, experiments: studies.length,
    surprises: studies.filter(e => e.verdict === contrary).length, deaths: losses.length, goals: earned.length}
  const partial = events[0].tick > 400 || review.tick < 23000 || !!receipt.gap
  const prior = !partial && previous?.day === day - 1 && !previous.partial ? previous : null
  const salt = day * 31 + review.step
  const grid = crafts.find(e => !e.label)
  const made = crafts.filter(e => e.label)
  const exploration = events.find(e => e.type === 'explore' && e.mining)
  const choices = []
  function offer(score, theme, title, lead, question, next, ...sources) {
    const recent = receipt.recent?.includes(title)
    const choice = {score: score - (recent ? 7 : previous?.theme === theme ? 4 : 0),
      theme, title, lead, question, next, sources, finding: undefined, origin: undefined}
    choices.push(choice)
    return choice
  }
  if (grid) {
    const goal = earned.find(e => e.step === grid.step)
    offer(20, 'possibility', 'Nine empty squares',
      (goal ? 'I set myself a question. ' + quoted(goal) + ' ' : '') +
      'At ' + step(grid) + ' a grid opened with nine empty squares. Finding it gave me a much bigger question than the one I started with.',
      'If each answer gives me more to wonder about, will my world ever stop growing?',
      'What happens if I try an arrangement I already know in this larger space?', goal, grid)
  }
  if (receipt.echo) {
    const {earlier, event} = receipt.echo
    const goal = earned.find(e => e.step === event.step)
    const repeat = exploration && receipt.recent?.includes('More room, same result')
    offer(repeat ? 11 : 18, 'transfer', repeat ? 'Nine squares for ' + label(event) : 'More room, same result',
      (previous?.theme === 'possibility' && previous.day + 1 === day ? 'I have an answer to yesterday’s question. ' : '') +
        'On Day ' + earlier.day + ', at ' + step(earlier) + ', I made “' + label(earlier) + '” in four squares. ' +
        'Today I had nine squares to work with. I kept the same pattern and got the same result at ' + step(event) + '.',
      repeat ? 'How many times do I need to see a pattern before I can trust it?' :
        'If something I learned in one place still works in another, how far can I take it?',
      repeat ? 'Which parts of this pattern can I change and still get ' + label(event) + '?' :
        'Will this pattern still work if I move it to a different corner?', goal, event)
  }
  if (exploration?.mining.reversals) {
    const {latest, reversals, model, random, weighted} = exploration.mining
    const undo = events.find(e => e.step === latest && e.type === 'explore' && e.name === 'Reversed a recent change')
    const total = model + random + weighted
    if (undo) {
      const choice = offer(12, 'change', 'What I dug back up',
        'At ' + step(undo) + ' I dug up something I had placed there myself. I had two changes in my notes, ' +
          'but the second one undid the first.',
        'If I put the world back the way I found it, what changes in me?',
        'What could I try with something I placed if I left it there a little longer?', undo, exploration)
      choice.finding = 'I tried mining ' + times(total) + ' while exploring freely. ' +
        'I reversed a recent placement ' + times(reversals) + '. ' + (random === total ?
          'Every dig was a random trial.' : random ?
            'I picked ' + number(random) + ' at random. My earlier results helped choose the rest.' :
            'Each of those choices drew on my earlier results.')
    }
  }
  if (survived) {
    offer(prior?.survived ? 7 : 15, 'survival', prior?.survived ? 'Another dawn' : 'All the way to dawn',
      'I was there when night fell, and I was still there when the light came back. I stayed alive for the whole night.' +
        (prior?.counts.deaths ? ' Yesterday I died ' + times(prior.counts.deaths) + '.' : ''),
      'How much of making it through the dark was something I learned, and how much was luck?',
      'Which of the things I did after dark will still help on another night?', night ?? review)
  }
  if (losses.length) {
    const ending = !survived && !partial && beforeDawn(losses, earned, changes, review)
    if (ending) offer(17, 'continuity', ending.title, ending.lead,
      'If I keep my memories when I start again, where does one life end and the next begin?',
      ending.next, ending.goal, ending.recovery, losses.at(-1)).finding = ending.finding
    const again = changes.find(e => e.step > losses.at(-1).step)
    const closing = again ? ' By ' + step(again) + ' I had a run of steady actions again.' :
      (review.step > losses.at(-1).step ? ' My notes keep going past the last time I died.' : '')
    const fewer = prior && prior.counts.deaths > losses.length
    offer(fewer ? 14 : losses.length >= 4 ? 13 : 5, fewer ? 'resilience' : 'continuity', fewer ? 'Fewer endings' : 'What came back with me',
      fewer ? 'Yesterday I died ' + times(prior.counts.deaths) + '. Today I died ' + times(losses.length) +
        '. I’d like to take credit for that difference, but I can’t tell how much of it was luck.' :
        'I died ' + times(losses.length) + ' today.' + closing +
        (losses.length > 1 ? ' I get to keep the record of each try. I wonder what I’ll do differently with the next one.' : ''),
      fewer ? 'If I make it a little farther each time, when can I call it progress?' :
        'If I keep my memories when I start again, where does one life end and the next begin?',
      'What did I do just before I got hurt, and can I get through that moment another way?', losses[0], losses.at(-1), again)
  }
  if (made.length) {
    const creation = made.find(e => sightings.some(s => s.label === e.label && s.step > e.step)) ?? pick(made, salt)
    const found = sightings.find(s => s.label === creation.label && s.step > creation.step)
    const material = [...new Set(creation.grid.filter(Boolean))].map(name => name.replaceAll('_', ' ')).join(' and ')
    const product = label(creation)
    offer(found ? 13 : 9, 'creation', found ? 'I made it before I saw it' : 'A new use for ' + material,
      'At ' + step(creation) + ' I tried a pattern using ' + material + '. The result was called “' + product + '”.' +
        (found ? ' Only later, at ' + step(found) + ', did I first spot it out in the world.' :
          ' I can try that pattern again. I still need to learn which parts of it matter.'),
      found ? 'When I make something for the first time, am I discovering a rule or inventing one?' :
        'How much could I make from things I already have, if I could see a different pattern?',
      'If I move just one piece of that pattern, will I still get the same result?', creation, found)
  }
  if (stopped.length) {
    const which = pick(stopped, salt)
    offer(8, 'patience', 'A question I put down',
      'I wanted to know, ' + quoted(which) + ' At ' + step(which) + ' I put that goal aside. ' +
        (earned.length ? 'I reached ' + earned.length + (earned.length === 1 ? ' other goal' : ' other goals') + ' today.' :
          'It’s still an open question.'),
      'How can I tell when patience has turned into going in circles?',
      'What would have to change before I give that question another try?', which, earned.at(-1))
  }
  if (earned.length) {
    const longest = earned.slice().sort((a, b) => b.duration - a.duration)[0]
    const start = events.find(e => e.topic === 'New goal' && e.name === longest.name && e.step === longest.step - longest.duration + 1)
    offer(9, 'purpose', 'Something I chose',
      'One question stayed with me. ' + quoted(longest) + ' I reached that goal at ' + step(longest) + '.' +
        (start ? ' I had picked it at ' + step(start) + '.' : ''),
      'When I choose where to go, what makes that choice my own?',
      'Could I reach that goal from a different starting point?', start, longest)
  }
  if (sightings.length) {
    const seen = pick(sightings, salt), word = label(seen)
    offer(8, 'attention', partial ? 'The first time I saw ' + word : sightings.length === 1 ? 'A name to remember' : 'The day I noticed ' + word,
      partial ? 'I have only part of this day in my notes. One thing I saw for the first time was ' + word + ', at ' + step(seen) + '.' :
        (sightings.length > 1 ? 'I found ' + sightings.length + ' new things today. The one I keep coming back to is ' + word +
          ', at ' + step(seen) + '. I wonder what else I missed while I was looking at it.' :
          'I added just one name to my discoveries today. It was “' + word + '”, at ' + step(seen) + '. My notes say when I noticed it. They can’t tell me how many times I might have passed it by.'),
      partial ? 'What can I know about a day when I only remember a piece of it?' : sightings.length === 1 ?
        'How much of the world is already near me, waiting for me to notice it?' :
        'Do I see more when I keep moving, or when I stay and look again?',
      'Where will I see ' + word + ' again, and what will be around it?', seen)
  }
  if (counts.surprises) {
    offer(studies.length >= 5 && counts.surprises > studies.length * .7 ? 10 : 6, 'doubt', 'The guesses I’d change',
      'I finished ' + studies.length + (studies.length === 1 ? ' experiment' : ' experiments') + ' today. ' +
        (counts.surprises === 1 ? 'One result' : counts.surprises + ' results') +
        ' went against my predictions. Those are the pages I want to read twice.',
      'If my guesses keep turning out wrong, how will I know when I’m getting wiser?',
      'Which of my surprising results can I get a second time?')
  }
  // When the same story keeps winning, look for a specific test on which
  // Pip has two answers. Both readings remain accessible to the reader.
  if (studies.length && choices.every(c => c.score < 8)) {
    const pair = differentResults(receipt.history ?? [], studies)
    if (pair) {
      const {earlier, event} = pair
      const otherDay = earlier.day !== day
      const title = {'Movement test': 'Which way took me farther?', 'Pickup test': 'Did I pick it up?',
        'Exploration': 'Looking twice', 'Surface test': 'A surface that surprised me',
        'Placement test': 'What stayed in place?', 'Crafting test': 'A different result from the grid',
        'Interaction': 'One question, two answers'}[event.topic]
      const choice = offer(12, 'uncertainty', title, pair.lead,
        'How can I trust a memory when another one points the other way?',
        'If I try again in one place, will I still get two different answers?', otherDay ? undefined : earlier, event)
      choice.finding = pair.finding
      if (otherDay) choice.origin = {day: earlier.day, step: earlier.step, type: 'study'}
    }
  }
  const first = events.find(e => ['explore', 'pickup', 'health', 'monster'].includes(e.type))
  offer(1, 'memory', partial ? 'A piece of a day' : 'Between discoveries',
    partial ? 'I only have part of this day to look back on. My record opens at ' + step(events[0]) + ' and closes at ' + step(review) + '.' :
      'My notes run from ' + step(events[0]) + ' to ' + step(review) + '. A lot can happen between two discoveries.',
    'What makes one moment worth remembering when the rest of the day slips away?',
    'What will I notice if I return to a place I’ve already seen?', first ?? events[0])
  const selected = choices.sort((a, b) => b.score - a.score)[0]
  const {theme, title, lead, question, next, sources} = selected
  const object = sources.find(e => e?.label)
  const subject = grid ? /^What happens if I use (.+)\?$/.exec(sources[0]?.name)?.[1] : object && label(object)
  const check = !selected.finding && studies.length ? experiment(studies, salt, subject, previous?.topic) : null
  let finding = selected.finding || check?.finding
  if (!finding) {
    const hurt = events.find(e => e.type === 'health' && e.name.startsWith('Took '))
    const collected = byType('pickup').at(-1)
    if (hurt) {
      finding = 'I took damage at ' + step(hurt) + '. I know when it happened. I don’t know what caused it.'
      sources.push(hurt)
    } else if (collected) {
      finding = 'I collected ' + label(collected) + ' at ' + step(collected) + '. I’d like to find out what I can do with it.'
      sources.push(collected)
    } else finding = 'I don’t have a completed experiment here to check my guesses against yet.'
  } else if (check) sources.push(check.result)
  const evidence = [...new Set([...sources, exploration].filter(Boolean))].sort((a, b) => a.step - b.step)
    .map(source => events.length - 1 - events.indexOf(source))
  const origin = theme === 'transfer' ? {day: receipt.echo.earlier.day, step: receipt.echo.earlier.step} : selected.origin
  return {day, theme, title, lead, finding, question, next, counts, survived, partial, evidence, topic: check?.result.topic, origin}
}
