// Test process only. Avoid any provider or player traffic during browser checks.
const https = require('node:https')
const { PassThrough } = require('node:stream')
const { syncBuiltinESMExports } = require('node:module')
const original = https.request
https.request = function (url, options, callback) {
  if (url !== 'https://hermes.invalid/v1/chat/completions') return original.apply(this, arguments)
  const req = new PassThrough()
  req.end = (body) => {
    const payload = JSON.parse(body)
    const data = JSON.parse(payload.messages.at(-1).content)
    const ok =
      options.headers.Authorization === 'Bearer fixture-key' &&
      !body.includes('P007') &&
      !JSON.stringify(data).includes('total_pay')
    const res = new PassThrough()
    res.statusCode = ok ? 200 : 403
    callback(res)
    if (payload.tools) {
      const plan = {
        name: '模型生成的激活策略',
        audience: '未激活的新用户',
        event: 'tutorial_complete',
        channels: ['in_app', 'email'],
        algorithm: 'contextual',
        features: ['segment'],
        input: 'hermes',
        output: 'attribute',
        constraints: '每周一次',
        hours: data.previous ? 48 : 24,
      }
      const fn = { name: 'preview_strategy', arguments: JSON.stringify(plan) }
      res.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: fn }] } }] }))
      return req
    }
    const answer = { action_id: data.actions[0].id, reason: '符合候选资格' }
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
  }
  return req
}
syncBuiltinESMExports()
