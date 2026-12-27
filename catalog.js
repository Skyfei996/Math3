'use strict'
const { units, study, tasks, pages, pageUnits, steps } = catalog
const $ = id => document.getElementById(id)
const query = $('query'), page = $('page'), viewer = $('viewer')
const byId = new Map([...study, ...tasks].map(t => [t.id, t]))
const pageNumbers = Object.keys(pages).map(Number)
const paired = k => steps.filter(t => t.keys.includes(k))
const normalize = v => v.normalize('NFKC').toLowerCase().replace(/\s+/g,'').replace(/×/g,'*').replace(/÷/g,'/')
const node = (tag, text, cls) => {
  const el = document.createElement(tag)
  if (text) el.textContent = text
  if (cls) el.className = cls
  return el
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  return svg
}
function button(label, fn, cls) {
  const b = node('button', label, cls)
  b.onclick = fn
  return b
}
function link(label, href, cls) {
  const a = node('a', label, cls)
  a.href = href
  a.onclick = rememberList
  return a
}
const tabs = [['movie','知识点动画'], ['write','逐步讲题'], ['photo','课本原图']]
const chapters = [...$('chapters').children]
let unit = -1, tab = 0, index = 0, selectedPage = 0, concept = ''
const returnKey = 'math3.list.' + new URL('.', location.href).pathname
function rememberList(event) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  if ($('menu').open) $('menu').close()
  const state = {unit, tab, index, selectedPage, concept, search:query.value, y:scrollY}
  history.replaceState(state, '')
  try { sessionStorage.setItem(returnKey, JSON.stringify(state)) } catch {}
}
function openList() {
  const returning = ['#study','#steps','#home'].includes(location.hash)
  let state = history.state
  try {
    if (returning && !state) state = JSON.parse(sessionStorage.getItem(returnKey))
    sessionStorage.removeItem(returnKey)
  } catch {}
  tab = location.hash === '#steps' ? 1 : 0
  if (state && tabs[state.tab] && Number.isInteger(state.index) && state.index >= 0) {
    unit = units[state.unit] ? state.unit : -1
    tab = state.tab
    selectedPage = pages[state.selectedPage] ? state.selectedPage : 0
    concept = byId.has(state.concept) ? state.concept : ''
    query.value = state.search || ''
    render(false, state.index)
    if (returning) scrollTo(0, state.y)
  } else {
    render()
    if (returning) goToList()
  }
}
function reset() {
  unit = -1
  selectedPage = 0
  concept = query.value = ''
}
function goToList() {
  $('library').scrollIntoView({block:'start'})
}
function choosePage(p) {
  reset()
  selectedPage = p
  tab = 1
  render()
  goToList()
}
function chooseConcept(id) {
  reset()
  concept = id
  tab = 1
  render()
  goToList()
}
chapters.forEach((card, i) => {
  const count = list => list.filter(t => t.unit === i).length
  const arrow = node('span', '', 'go')
  arrow.append(icon('arrow'))
  card.append(node('b', String(i+1).padStart(2,'0')), node('strong',units[i]),
    node('small', count(study) + ' 个知识点 · ' + count(tasks) + ' 项练习'), arrow)
  card.onclick = () => {
    const next = unit === i ? -1 : i
    reset()
    unit = next
    render()
  }
})
$('all').onclick = () => { reset(); render() }
tabs.forEach(([symbol, title], i) => {
  const b = button(title, () => { tab = i; render() })
  b.prepend(icon(symbol))
  b.append(node('small'))
  $('tabs').append(b)
})
page.add(new Option('按页码查找','0'))
for (const p of pageNumbers) page.add(new Option('第 ' + p + ' 页', p))
page.onchange = () => choosePage(+page.value)
query.oninput = () => {
  unit = -1
  concept = ''
  selectedPage = 0
  render(true)
}
document.addEventListener('keydown', e => {
  if ($('menu').open || viewer.open || e.isComposing) return
  if (e.key === '/' && !e.altKey && !e.ctrlKey && !e.metaKey && document.activeElement !== query) {
    e.preventDefault()
    query.focus()
    query.select()
  } else if (e.key === 'Enter' && document.activeElement === query) {
    query.blur()
    goToList()
  }
})
function matches() {
  let text = query.value.normalize('NFKC').trim()
  const pagePattern = /(?:第\s*)?(\d+)\s*页|^(\d+)(?=\s|$)/
  const found = text.match(pagePattern)
  const p = found ? +(found[1] || found[2]) : selectedPage || null
  const question = text.match(/(?:第\s*)?(\d+)\s*题/)
  if (found) text = text.replace(found[0],' ')
  if (question) text = text.replace(question[0],' ')
  const words = text.trim().split(/\s+/).map(normalize).filter(Boolean)
  const term = normalize(text)
  const exactTask = term && tasks.some(t => normalize(t.title) === term)
  const contains = fields => {
    const hay = normalize(fields.join('|'))
    return words.every(w => hay.includes(w))
  }
  const inUnit = u => unit === -1 || u === unit
  const rows = steps.filter(r => {
    if (!inUnit(pageUnits[r.page]) || (concept && !r.keys.includes(concept)) || (p !== null && p !== r.page)) return false
    const task = byId.get(r.id.slice(0,4))
    if (question && !normalize([task?.label,r.title].join('|')).includes('第' + Number(question[1]) + '题')) return false
    return contains([r.id, r.title, units[pageUnits[r.page]], task?.group, task?.label, task?.title, task?.detail,
      ...r.keys, ...(exactTask ? [] : r.keys.map(k => byId.get(k).title))])
  })
  const byQuestion = !!(question || exactTask || /^[eq]\d/.test(term))
  const linked = new Set(rows.flatMap(r => r.keys))
  const lessons = study.filter(t => {
    if (byQuestion || (p !== null && !term)) return linked.has(t.id)
    return inUnit(t.unit) && (!concept || concept === t.id) && (p === null || t.refs.includes(p)) &&
      contains([t.id, units[t.unit], t.title, t.detail, t.extra])
  })
  const refs = new Set(rows.map(t => t.page))
  if (!byQuestion) for (const t of lessons) for (const n of t.refs) refs.add(n)
  const images = pageNumbers.filter(n => inUnit(pageUnits[n]) && (p === null || p === n) &&
    ((!words.length && !question && !concept) || refs.has(n)))
  return { results: [lessons, rows, images], preferSteps: byQuestion || p !== null }
}
function row(item) {
  const lesson = !!item.refs
  const u = lesson ? item.unit : pageUnits[item.page]
  const href = lesson ? 'animations/' + item.id + '.html' : 'steps/' + item.href
  const el = node('article', '', 'row c' + u + (lesson ? '' : ' question'))
  const info = node('div', '', 'info'), title = node('h3')
  title.append(link(item.title, href))
  info.append(title)
  if (lesson) info.append(node('p', item.detail))
  else {
    const keys = node('div', '', 'keys')
    for (const id of item.keys) {
      const a = link(id + ' ' + byId.get(id).title, 'animations/' + id + '.html')
      a.title = '打开知识点动画'
      keys.append(a)
    }
    info.append(keys)
    if (item.note || item.inferred) info.append(node('p', item.note || '推定补全，原图未核实。', 'note'))
  }
  const refs = node('div', '', 'pages')
  refs.append(icon('book'))
  for (const [i, p] of (item.refs || [item.page]).entries()) {
    if (i) refs.append('、')
    const b = button(p, () => showPage(p))
    b.title = '查看第 ' + p + ' 页原图'
    b.setAttribute('aria-label', b.title)
    refs.append(b)
  }
  refs.append('页')
  el.append(node('span',item.id,'code'),info,refs)
  if (lesson) {
    const b = button('配套题 ' + paired(item.id).length, () => chooseConcept(item.id), 'pair')
    b.append(icon('right'))
    el.append(b)
  }
  const action = link(lesson ? '看动画' : '看讲解', href, 'action')
  action.prepend(icon(lesson ? 'play' : 'write'))
  el.append(action)
  return el
}
function photo(p) {
  const b = button('第 ' + p + ' 页', () => showPage(p), 'sheet')
  const img = node('img')
  img.loading = 'lazy'
  img.alt = '课本原图'
  img.src = pages[p]
  b.prepend(img)
  return b
}
function render(searching = false, number = 0) {
  const {results, preferSteps} = matches()
  if (searching) {
    tab = preferSteps || !results[0].length ? 1 : 0
    if (!results[tab].length && results[1-tab].length) tab = 1-tab
  }
  index = number
  page.value = selectedPage
  $('all').setAttribute('aria-pressed', unit === -1)
  chapters.forEach((card,i) => card.setAttribute('aria-pressed', unit === i))
  ;[...$('tabs').children].forEach((b,i) => {
    b.setAttribute('aria-pressed', i === tab)
    b.lastChild.textContent = results[i].length
  })
  const filters = $('filters')
  filters.replaceChildren()
  const label = units[unit] || byId.get(concept)?.title || (selectedPage && '第 ' + selectedPage + ' 页')
  if (label || query.value.trim()) {
    filters.append(node('span', label || '搜索“' + query.value.trim() + '”'),
      button('清除筛选', () => { reset(); render() }))
  }
  const list = $('results'), pager = $('pager'), items = results[tab]
  list.className = tab === 2 && items.length ? 'photos' : ''
  list.replaceChildren()
  pager.replaceChildren()
  if (!items.length) {
    list.append(node('p', results.some(x => x.length) ? '这一栏没有匹配内容，请切换上方分类。' :
      '没有找到相关内容。试试“锯木头”或“第 95 页第 4 题”。第 87、101 至 103 页尚未收录。', 'empty'))
    return
  }
  const size = tab === 2 ? 10 : 12, total = Math.ceil(items.length / size)
  index = Math.min(index, total - 1)
  list.append(...items.slice(size * index, size * (index + 1)).map(tab === 2 ? photo : row))
  if (total <= 1) return
  const turn = n => { render(false, n); goToList() }
  const before = button('上一页', () => turn(index - 1)), after = button('下一页', () => turn(index + 1))
  before.disabled = !index
  after.disabled = index === total - 1
  const jump = node('select')
  jump.setAttribute('aria-label','跳到结果页')
  for (let i=0; i<total; i++) jump.add(new Option((i+1) + ' / ' + total, i))
  jump.value = index
  jump.onchange = () => turn(+jump.value)
  pager.append(before, jump, after)
}
let current
function zoom(active) {
  $('paper').classList.toggle('large', active)
  $('zoom').textContent = active ? '适应' : '放大'
  $('paper').scrollTo(0,0)
}
function showPage(p) {
  current = pageNumbers.indexOf(p)
  $('number').textContent = '第 ' + p + ' 页'
  $('prev').disabled = current === 0
  $('next').disabled = current === pageNumbers.length - 1
  $('image').alt = '课本第 ' + p + ' 页'
  $('image').src = pages[p]
  zoom(false)
  if (!viewer.open) viewer.showModal()
}
$('next').onclick = () => showPage(pageNumbers[current + 1])
$('prev').onclick = () => showPage(pageNumbers[current - 1])
$('zoom').onclick = $('image').onclick = () => zoom(!$('paper').classList.contains('large'))
$('related').onclick = () => { viewer.close(); choosePage(pageNumbers[current]) }
viewer.onkeydown = e => {
  if (e.key === 'ArrowLeft') $('prev').click()
  if (e.key === 'ArrowRight') $('next').click()
}
function openMenu(title, entries) {
  $('menu').querySelector('h2').textContent = title
  $('links').replaceChildren()
  for (const [label, description, href] of entries) {
    const a = link(label, href)
    if (!href.endsWith('/index.html') && title === '学习资料') {
      a.onclick = null
      a.target = '_blank'
      a.rel = 'noopener'
    }
    a.append(node('small', description))
    $('links').append(a)
  }
  $('menu').showModal()
}
$('special').onclick = () => openMenu('趣味课堂', [
  ['好奇心俱乐部','当魔术师、小侦探或游园会总管，动手验证猜想。','field-lab/index.html'],
  ['小河狸锯木头 · 动画','先猜锯几次，再听讲解、看动画。','20261227-beaver.html'],
  ['小河狸锯木头 · 逐步讲解','试着改变木头长度、段数和每次用时。','20261227-beaver-steps.html']
])
$('resources').onclick = () => openMenu('学习资料', [
  ['课件清单','查看知识点与练习的对应关系，勾选制作进度。','20261226-course-checklist.html'],
  ['数学观察室','打开知识点动画原目录。','animations/index.html'],
  ['逐步讲题目录','按练习、例题、推定补全或测量示例筛选。','steps/index.html'],
  ['简易方程与多边形的面积','课本笔记 · 第 62 至 86 页、第 88 至 100 页','20261226-equations-and-areas-read.html'],
  ['植树问题与总复习','课本笔记 · 第 104 至 115 页','20261226-tree-planting-and-review-read.html']
])
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close()
  dialog.onclick = e => {
    if (e.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close()
  }
}
openList()
