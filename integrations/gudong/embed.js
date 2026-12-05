(function () {
  'use strict'

  // 店知只保留这些 section；导航里已经不出现其余入口，这里再兜底一次，
  // 避免上游页面的快捷卡片把用户带进空白页。
  var EMBEDDED = {
    dashboard: true,
    'online-im': true,
    orders: true,
    items: true,
    'auto-delivery': true,
    cards: true,
    accounts: true
  }

  function post(message) {
    try {
      parent.postMessage(Object.assign({ source: 'xianyu' }, message), '*')
    } catch (error) {
      /* 父窗口尚未就绪时忽略。 */
    }
  }

  function activeSection() {
    var active = document.querySelector('.content-section.active')
    return active ? active.id.replace(/-section$/, '') : ''
  }

  // 上游用 showSection() 切页；内联 onclick 解析到全局属性，包一层即可拦截。
  var showSection = window.showSection
  if (typeof showSection === 'function') {
    window.showSection = function (name) {
      if (!EMBEDDED[name]) return undefined
      var result = showSection.apply(this, arguments)
      post({ type: 'section', section: name })
      return result
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return
    var data = event.data
    if (!data || data.source !== 'dianzhi' || data.type !== 'navigate') return
    if (!EMBEDDED[data.section]) return
    if (typeof window.showSection === 'function') window.showSection(data.section)
  })

  function ready() {
    document.documentElement.dataset.dianzhiEmbed = '1'
    post({ type: 'ready', section: activeSection() })
  }

  if (document.readyState === 'complete') ready()
  else window.addEventListener('load', ready)
})()
