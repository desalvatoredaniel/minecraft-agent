// Only use entries from the public event projection. The diary is downstream
// of play. Nothing here feeds the action network, goal picker or researcher.
const number = n => n.toLocaleString('en-US')
const times = n => n === 1 ? 'once' : n === 2 ? 'twice' : number(n) + ' times'
const step = event => 'step ' + number(event.step)
const label = event => event.label.replaceAll('_', ' ')
const pick = (options, salt) => options[salt % options.length]
const quoted = event => '“' + event.name + '”'
const contrary = 'Contradicted prediction'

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
  const choices = []
  function offer(score, theme, title, lead, question, next, ...sources) {
    choices.push({score: score - (previous?.theme === theme ? 4 : 0), theme, title, lead, question, next, sources})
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
    offer(18, 'transfer', 'More room, same result',
      (previous?.theme === 'possibility' && previous.day + 1 === day ? 'I have an answer to yesterday’s question. ' : '') +
        'On Day ' + earlier.day + ', at ' + step(earlier) + ', I made “' + label(earlier) + '” in four squares. ' +
        'Today I had nine squares to work with. I kept the same pattern and got the same result at ' + step(event) + '.',
      'If something I learned in one place still works in another, how far can I take it?',
      'Will this pattern still work if I move it to a different corner?', goal, event)
  }
  if (survived) {
    offer(prior?.survived ? 7 : 15, 'survival', prior?.survived ? 'Another dawn' : 'All the way to dawn',
      'I was there when night fell, and I was still there when the light came back. I stayed alive for the whole night.' +
        (prior?.counts.deaths ? ' Yesterday I died ' + times(prior.counts.deaths) + '.' : ''),
      'How much of making it through the dark was something I learned, and how much was luck?',
      'Which of the things I did after dark will still help on another night?', night ?? review)
  }
  if (losses.length) {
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
  const check = studies.length ? experiment(studies, salt, subject, previous?.topic) : null
  let finding = check ? check.finding : ''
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
  } else sources.push(check.result)
  const evidence = [...new Set(sources.filter(Boolean))].sort((a, b) => a.step - b.step)
    .map(source => events.length - 1 - events.indexOf(source))
  const origin = theme === 'transfer' ? {day: receipt.echo.earlier.day, step: receipt.echo.earlier.step} : undefined
  return {day, theme, title, lead, finding, question, next, counts, survived, partial, evidence, topic: check?.result.topic, origin}
}
