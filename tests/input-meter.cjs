'use strict'

// Both functions are embedded in an isolated OpenCode plugin using toString().
// Keep their dependencies local and their output limited to fixed numeric fields.
function measureSystem(parts, encode) {
  const out = { context:0, untagged:0, coreInstructions:0, coreEnvironment:0,
    coreTemp:0, coreDate:0, otherInstructions:0, unknownParts:0 }
  const tokens = text => {
    let n
    try { n = encode(text) } catch {}
    if (!Number.isSafeInteger(n) || n < 0) throw Error('System token measurement failed')
    return n
  }
  const texts = []
  if (!Array.isArray(parts)) { out.unknownParts++; return out }
  for (const part of parts) {
    const text = typeof part === 'string' ? part : part?.text
    if (typeof text !== 'string') { out.unknownParts++; continue }
    texts.push(text)
    const tags = part?.metadata?.experimental?.instructions
    if (tags == null || (Array.isArray(tags) && !tags.length)) {
      out.untagged += tokens(text)
      continue
    }
    // A hook can replace a system part without refreshing its attribution.
    // Never attribute stale metadata to the outgoing prompt.
    const sources = Array.isArray(tags) && tags.every(t => typeof t?.text === 'string' &&
      typeof t.key === 'string') ? tags.map(t => t.text) : null
    if (!sources || (sources.join('\n\n') !== text && sources.join('\n') !== text)) {
      out.unknownParts++
      out.untagged += tokens(text)
      continue
    }
    for (const tag of tags) {
      const n = tokens(tag.text)
      switch (tag.key) {
        case 'core/instructions': out.coreInstructions += n; break
        case 'core/environment': out.coreEnvironment += n; break
        case 'core/temp-dir': out.coreTemp += n; break
        case 'core/date': out.coreDate += n; break
        default: out.otherInstructions += n
      }
    }
  }
  // OpenCode 2.6.7 joins system parts with LF in the developer message.
  // Per-source estimates need not add up due to separators and BPE boundaries.
  out.context = tokens(texts.join('\n'))
  return out
}

function measureWire(payload, encode, profile) {
  const out = { visible:0, user:0, developer:0, system:0, assistant:0,
    instructions:0, tools:0, other:0, unknownFields:0, profiles:0 }
  const keys = ['context','untagged','coreInstructions','coreEnvironment','coreTemp',
    'coreDate','otherInstructions','unknownParts']
  const valid = profile && keys.every(k => Object.hasOwn(profile,k) &&
    Number.isSafeInteger(profile[k]) && profile[k] >= 0)
  for (const k of keys) out[k] = valid ? profile[k] : 0
  if (valid) out.profiles = 1
  const tokens = text => {
    let n
    try { n = encode(text) } catch {}
    if (!Number.isSafeInteger(n) || n < 0) throw Error('Wire token measurement failed')
    return n
  }
  const unknown = () => { out.unknownFields++; return 0 }
  const checkKeys = (obj, known) => {
    for (const k of Object.keys(obj)) if (!known.includes(k)) unknown()
  }
  const content = value => {
    if (typeof value === 'string') return tokens(value)
    if (!Array.isArray(value)) return unknown()
    let n = 0
    for (const part of value) {
      if (typeof part === 'string') n += tokens(part)
      else if (['text','input_text','output_text','summary_text'].includes(part?.type) &&
        typeof part.text === 'string') {
        checkKeys(part,['text','type','annotations','logprobs','cache_control'])
        n += tokens(part.text)
      } else unknown() // no guess for media, encrypted content or unfamiliar formats
    }
    return n
  }
  const message = item => {
    if (!item || typeof item !== 'object') return unknown()
    if (['function_call_output','custom_tool_call_output'].includes(item.type)) {
      checkKeys(item,['type','id','call_id','status','output'])
      out.other += content(item.output)
    } else if (['function_call','custom_tool_call'].includes(item.type)) {
      checkKeys(item,['type','id','call_id','status','name','arguments','input'])
      out.other += content(item.name) + content(item.arguments ?? item.input)
    } else if (item.type === 'reasoning') {
      checkKeys(item,['type','id','status','summary','content'])
      if (item.summary != null) out.other += content(item.summary)
      if (item.content != null) out.other += content(item.content)
    } else if (!item.type || item.type === 'message') {
      checkKeys(item,['type','id','role','content','status','phase','name','tool_calls','tool_call_id'])
      const calls = Array.isArray(item.tool_calls) && item.tool_calls.length > 0
      if (calls) out.other += tokens(JSON.stringify(item.tool_calls))
      if (item.name != null) out.other += content(item.name)
      if (calls && item.content == null) return
      const n = content(item.content)
      switch (item.role) {
        case 'user': out.user += n; break
        case 'developer': out.developer += n; break
        case 'system': out.system += n; break
        case 'assistant': out.assistant += n; break
        case 'tool': case 'function': out.other += n; break
        default: unknown(); out.other += n
      }
    } else unknown()
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    unknown()
    return out
  }
  // Exclude transport fields, controls, identifiers and opaque references from
  // visible content. Unrecognized fields and previous_response_id flag gaps.
  checkKeys(payload, ['type','model','input','messages','system','instructions','tools','tool_choice',
    'stream','stream_options','max_tokens','max_output_tokens','max_completion_tokens','stop',
    'temperature','top_p','presence_penalty','frequency_penalty','parallel_tool_calls','store',
    'metadata','safety_identifier','top_logprobs','prompt_cache_key','prompt_cache_retention',
    'include','reasoning','reasoning_effort','text','service_tier','max_tool_calls','truncation',
    'response_format','seed','user'])
  if (payload.instructions != null) out.instructions = content(payload.instructions)
  if (payload.system != null) out.system = content(payload.system)
  if (payload.input != null && payload.messages != null) unknown()
  const input = payload.input ?? payload.messages
  if (typeof input === 'string') out.user += tokens(input)
  else if (Array.isArray(input)) input.forEach(message)
  else unknown()
  // JSON sizes are local estimates. Provider schema templates and framing
  // remain unknown, and the context breakdown is never charged a second time.
  if (Array.isArray(payload.tools)) {
    if (payload.tools.length) out.tools = tokens(JSON.stringify(payload.tools))
  } else if (payload.tools != null) unknown()
  const format = payload.text?.format ?? payload.response_format
  if (format?.type === 'json_schema') out.other += tokens(JSON.stringify(format))
  out.visible = out.user + out.developer + out.system + out.assistant +
    out.instructions + out.tools + out.other
  if (!Number.isSafeInteger(out.visible)) throw Error('Wire token count overflow')
  return out
}

module.exports = {measureSystem, measureWire}
