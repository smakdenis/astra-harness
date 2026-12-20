import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
const root = path.resolve(import.meta.dirname, '..')
const forbiddenName = /^(?:auth\.json|credentials.*|\.env(?:\..*)?|.*\.(?:db|log|jsonl|bak|pem|key|p12|pfx|zip))$/i
const patterns = [
  /(?:gh[pousr]_|github_pat_)[a-zA-Z0-9_]{20,}/,
  /(?:sk-|vck_)[a-zA-Z0-9_-]{20,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /[A-Z]:[\\/](?:Users|Documents and Settings)[\\/][^\s"'<>]+/i,
  /\/Users\/[a-zA-Z0-9_.-]+\//,
  /ses_[a-z0-9]{12,}/i,
  /(?:apiKey|api_key|access_token|refresh_token|password)["']?\s*[:=]\s*["'][a-zA-Z0-9_+/=-]{24,}["']/i,
]
let count = 0
function walk(directory) {
  for (const entry of fs.readdirSync(directory, {withFileTypes:true})) {
    if (entry.name === '.git') continue
    const file = path.join(directory, entry.name)
    assert.ok(!entry.isSymbolicLink(), 'Unexpected symbolic link')
    if (entry.isDirectory()) { walk(file); continue }
    const relative = path.relative(root, file)
    assert.ok(!forbiddenName.test(entry.name), 'Unexpected private file name ' + relative)
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(!text.includes('\0'), 'Unexpected binary file ' + relative)
    for (const pattern of patterns) assert.ok(!pattern.test(text), 'Review private data pattern in ' + relative)
    count++
  }
}
walk(root)
console.log('PASS privacy scan, ' + count + ' source files')
