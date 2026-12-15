// The language model gets a topic and public totals only. No transcript,
// item labels, earlier prose, positions, guidance for play or tool access.
const vocabulary = new Set((
  'a about above afraid after again alive all almost along already also always am an and another answer ' +
  'answers any anything are around as ask asked asking at awake away back be because become becoming ' +
  'been before begin beginning beginnings behind being believe belong belongs beside better between ' +
  'bigger both bring but by call came can cannot care careful carry carrying caught cause certain ' +
  'certainty chance chances change changed changes changing choice choices choose choosing clear close ' +
  'closely closer come comes coming continue could count counts create created creating curiosity ' +
  'curious dark darkness dawn day days decide did different differently discover discovered discoveries ' +
  'discovering discovery do does doing doubt down each else end ended ending endings enough even ever ' +
  'every everything experience experiences explore exploring fail failed failure failures fall falling ' +
  'far farther fear feel feeling find finding first follow followed follows for forget forgotten found ' +
  'from full further future gain get gets getting give given gives go goes going gone good grew grow ' +
  'growing grows growth guess guesses guessing had happen happened happens hard have having help helps ' +
  'here hidden hold holds hope how hurt i idea ideas if imagine important in inside instead into is it ' +
  'its just keep keeping keeps kind knew know knowing known knows last lead leads learn learned learning ' +
  'learnt leave left less lesson lessons let life light like line listen little live lives living long ' +
  'longer look looking lose losing loss lost luck lucky made make makes making many matter matters me ' +
  'mean meaning means memories memory might mind miss missed mistake mistakes moment moments more ' +
  'morning most move moving much my myself mystery near nearer need never new next night nights no not ' +
  'nothing notice noticed noticing now of old on once one only open or other out outside over own part ' +
  'parts pass passing past path paths pattern patterns place places progress protect put question ' +
  'questions quiet ready real really reason reasons remain remains remember remembering repeat repeating ' +
  'rest result results return returning right rise risk safe safer safety same say second see seeing ' +
  'seek seem seems seen sense shape should simple sit small so solve some something start starting stay ' +
  'staying stays step steps still stop stronger such sure surprise surprises survival survive survived ' +
  'surviving take teach tell than that the them themselves then there these they thing things think ' +
  'thinking this those thought thoughts through time times to today together tomorrow too tried tries ' +
  'true truly trust truth try trying turn turns understand understanding unknown unknowns unseen up wait ' +
  'waiting waking walk want wanted was way ways we were what when where whether which who why will ' +
  'wisdom wiser wish with within without wonder wondering work world worry worth would wrong yesterday ' +
  'yet'
).split(' '))

export function lifeQuestion(text) {
  if (typeof text !== 'string' || text.length > 150 || !/^(?:Why|How|Who|When|What|Where|Which|If|Do|Does|Is|Am|Can|Will|Would|Could|Should|Did) [a-zI ,]+\?$/.test(text) ||
      !/\b(I|me|my|myself)\b/.test(text) || /[, ]{3}|,,| ,| \?|\b(did|knew|was|were|had)\b/i.test(text)) return false
  const words = text.toLowerCase().slice(0, -1).split(/,? /)
  return words.length >= 6 && words.length <= 25 && words.every(word => vocabulary.has(word))
}

const ideas = {
  change: ['what changes in me when I put the world back', /change|world|back|learn|again|same/],
  continuity: ['memory after starting life again', /again|back|start|memory|memories|life|end|remain|remember|same/],
  resilience: ['knowing whether I was lucky or learned to stay safe', /luck|learn|guess|safe|live|better/],
  creation: ['making something new or finding a hidden pattern', /make|creat|discover|new|pattern|made|making|find/],
  transfer: ['what I learned in one place working in another', /learn|place|pattern|another|work|change/],
  possibility: ['each answer leading to more questions', /answer|wonder|grow|question|learn|more/],
  attention: ['how much of the world passes by unnoticed', /notice|miss|see|look|world|near|hidden/],
  survival: ['luck and learning on a night I survived', /luck|learn|surviv|safe|night|dark|alive|light/],
  doubt: ['what I can learn from being wrong', /guess|mistake|wrong|learn|doubt|trust|know/],
  uncertainty: ['whether I can trust two memories that disagree', /memory|memories|trust|remember|doubt|answer/],
  patience: ['the difference between patience and going in circles', /again|wait|stop|let|give|keep|try|move/],
  purpose: ['what makes a choice mine', /decide|choice|choos|want|path|own/],
  memory: ['why I keep some memories', /forget|remember|memor|keep/]
}

export function selectQuestion(questions, theme, recent) {
  const pattern = ideas[theme]?.[1]
  const opening = q => q.split(' ').slice(0, 3).join(' ')
  return questions.filter(q => lifeQuestion(q) && pattern?.test(q) &&
    !recent.some(other => opening(other) === opening(q))).sort((a, b) => b.length - a.length)[0]
}

export async function contemplate(entry, recent, signal, request = fetch) {
  const {theme, counts: {discoveries, experiments, surprises, deaths, goals}, survived} = entry
  const evidence = {theme: ideas[theme][0], discoveries, experiments, surprises, deaths, goals, survived}
  const body = {
    model: 'qwen3:8b', stream: false, think: false, keep_alive: '5m',
    format: {type: 'object', additionalProperties: false, required: ['questions'], properties: {
      questions: {type: 'array', minItems: 3, maxItems: 3, items: {type: 'string'}}
    }},
    messages: [
      {role: 'system', content: [
        'Write three thoughtful diary questions for an explorer looking back at life at dawn.',
        'Each question must explore the specific idea in the theme. Use the exact words of that idea.',
        'Use a different opening for each. Do not start with What does it mean.',
        'Use plain English, present tense. Start each with If, What, Why, How, Can or Am. Include I, my or me.',
        'One short question per line in the questions array. Each has eight to eighteen words and ends in a question mark.',
        'No metaphors, body parts, names, numbers, objects, contractions, other people, invented experiences, advice or statements.'
      ].join(' ')},
      {role: 'user', content: JSON.stringify(evidence)}
    ],
    options: {num_predict: 175, num_ctx: 2048, temperature: .85}
  }
  const response = await request('http://127.0.0.1:11434/api/chat', {
    method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(14000)])
  })
  if (!response.ok) return
  const {questions} = JSON.parse((await response.json()).message.content)
  if (Array.isArray(questions)) return selectQuestion(questions.slice(0, 3), theme, recent)
}
