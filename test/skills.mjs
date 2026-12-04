/**
 * 插件自带 skill 的分发验证。
 *
 * 覆盖：
 * - skills/ 目录下每个 <name>/SKILL.md 都能被 readSkills 读到
 * - frontmatter 必填字段（name / description）齐全，enabled: false 被跳过
 * - provider 的 list() / get() 契约（rank、source、locator、content）
 * - 正文里的 <SKILL_ROOT> / <PLUGIN_ROOT> 被替换
 * - 插件补充说明带上了当前 vaultPath
 * - index.js 真的注册了 provider（不是只写了模块没接线）
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { readSkills, createSkillProvider } from '../skills.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/')
const SKILLS_DIR = join(ROOT, 'skills')
const VAULT = join(os.tmpdir(), 'kb-test-skills').replaceAll('\\', '/')

let pass = 0
let fail = 0
function t(name, fn) {
  try {
    const extra = fn()
    console.log(`  PASS  ${name}${extra ? ' → ' + extra : ''}`)
    pass += 1
  } catch (e) {
    console.log(`  FAIL  ${name} — ${e.message}`)
    fail += 1
  }
}
function ok(v, m) { if (!v) throw new Error(m || '断言失败') }
function eq(a, b, m) { if (a !== b) throw new Error(`${m || ''} 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`) }

/* ================= 1. 目录与解析 ================= */
console.log('\n=== 1. skills/ 目录 ===')

t('skills/ 存在', () => ok(existsSync(SKILLS_DIR)))
t('有 kb 和 distill', () => {
  ok(existsSync(join(SKILLS_DIR, 'kb', 'SKILL.md')), 'kb/SKILL.md 缺失')
  ok(existsSync(join(SKILLS_DIR, 'distill', 'SKILL.md')), 'distill/SKILL.md 缺失')
})

const skills = readSkills([SKILLS_DIR])
t('readSkills 读到 2 个', () => eq(skills.length, 2, `实际 ${skills.length}`))
t('每个都有 name', () => {
  for (const s of skills) ok(s.name && s.name.length > 0, `缺 name: ${s.dir}`)
})
t('每个都有 description', () => {
  for (const s of skills) ok(s.description && s.description.length > 10, `${s.name} 的 description 太短`)
})
t('每个都有 body（frontmatter 之后）', () => {
  for (const s of skills) ok(s.body && s.body.trim().length > 100, `${s.name} 正文太短`)
})
t('name 与目录名一致', () => {
  for (const s of skills) {
    const dirName = s.dir.replace(/\\/g, '/').split('/').pop()
    eq(s.name, dirName, `${s.name} 与目录 ${dirName} 不一致`)
  }
})

/* ================= 2. enabled: false 被跳过 ================= */
console.log('\n=== 2. enabled 开关 ===')
{
  const tmp = join(os.tmpdir(), `kb-skill-test-${Date.now()}`)
  mkdirSync(join(tmp, 'off-skill'), { recursive: true })
  writeFileSync(
    join(tmp, 'off-skill', 'SKILL.md'),
    '---\nname: off-skill\ndescription: 这个应该被跳过\nenabled: false\n---\n\n# 内容\n',
    'utf8',
  )
  const got = readSkills([tmp])
  t('enabled: false 不注册', () => eq(got.length, 0, `实际 ${got.length}`))
  rmSync(tmp, { recursive: true, force: true })
}

/* ================= 3. provider 契约 ================= */
console.log('\n=== 3. provider list() / get() ===')

const provider = createSkillProvider([SKILLS_DIR], ROOT, VAULT)

t('provider.name 是 obsidian', () => eq(provider.name, 'obsidian'))

const listed = await provider.list()
t('list() 返回 2 条', () => eq(listed.length, 2, `实际 ${listed.length}`))
t('rank 是 600（随包提供，低于用户自装）', () => {
  for (const s of listed) eq(s.rank, 600, s.name)
})
t('source 是 bundled', () => {
  for (const s of listed) eq(s.source, 'bundled', s.name)
})
t('provider 是 obsidian', () => {
  for (const s of listed) eq(s.provider, 'obsidian', s.name)
})
t('带 invocation（模型和用户都能调）', () => {
  for (const s of listed) {
    ok(s.invocation?.modelInvocable === true, `${s.name} modelInvocable`)
    ok(s.invocation?.userInvocable === true, `${s.name} userInvocable`)
  }
})
t('带 locator 和 resourceBase', () => {
  for (const s of listed) {
    ok(s.locator && s.locator.length > 0, `${s.name} 缺 locator`)
    ok(s.resourceBase?.kind === 'directory', `${s.name} resourceBase`)
  }
})

/* ================= 4. get() 正文 ================= */
console.log('\n=== 4. get() 正文组装 ===')

for (const item of listed) {
  const got = await provider.get({ locator: item.locator, name: item.name })
  t(`${item.name} 能取到`, () => ok(got && got.content, '取不到'))
  t(`${item.name} 正文够长`, () => ok(got.content.length > 500, `实际 ${got.content.length}`))
  t(`${item.name} 带插件补充说明`, () => {
    ok(got.content.includes('在 dsh-plugin-obsidian 插件里使用'), '缺补充说明')
  })
  t(`${item.name} 补充说明含真实 vaultPath`, () => {
    ok(got.content.includes(VAULT), `未出现 ${VAULT}`)
  })
  t(`${item.name} 无未替换的占位符`, () => {
    ok(!got.content.includes('<SKILL_ROOT>'), '<SKILL_ROOT> 未替换')
    ok(!got.content.includes('<PLUGIN_ROOT>'), '<PLUGIN_ROOT> 未替换')
  })
}

t('get() 不返回 rank/locator（摘要里去掉）', async () => {
  const got = await provider.get({ locator: listed[0].locator, name: listed[0].name })
  ok(got.rank === undefined, 'rank 不该出现在 get() 结果里')
  ok(got.locator === undefined, 'locator 不该出现在 get() 结果里')
})

t('get() 找不到时返回 undefined', async () => {
  const got = await provider.get({ locator: '/nope', name: 'nope' })
  ok(got === undefined, `实际 ${JSON.stringify(got)}`)
})

/* ================= 5. 内容针对性 ================= */
console.log('\n=== 5. 两个 skill 的定位 ===')

const kb = await provider.get({ locator: listed.find((s) => s.name === 'kb').locator, name: 'kb' })
const distill = await provider.get({ locator: listed.find((s) => s.name === 'distill').locator, name: 'distill' })

t('kb 教检索', () => {
  ok(kb.content.includes('obsidian_search'), 'kb 未提 obsidian_search')
  ok(kb.content.includes('obsidian_read'), 'kb 未提 obsidian_read')
})
t('kb 补充说明提面板入口', () => ok(kb.content.includes('左侧导航') || kb.content.includes('知识库')))
t('distill 教写入', () => {
  ok(distill.content.includes('obsidian_write'), 'distill 未提 obsidian_write')
  ok(distill.content.includes('obsidian_index'), 'distill 未提 obsidian_index')
})
t('distill 强调 symptom 是检索主键', () => ok(distill.content.includes('symptom')))
t('distill 有「不该记的」判断', () => {
  ok(distill.content.includes('不该记') || distill.content.includes('不值得'), '缺筛选标准')
})

/* ================= 6. index.js 真的接线了 ================= */
console.log('\n=== 6. 插件接线 ===')

const indexSrc = readFileSync(join(ROOT, 'index.js'), 'utf8')
t('import 了 createSkillProvider', () => ok(indexSrc.includes('createSkillProvider')))
t('调用 ctx.skills.registerProvider', () => ok(indexSrc.includes('registerProvider')))
t('用 ctx.effect 包住（可卸载）', () => {
  // 找注册那一处（不是 import 那一行）
  const i = indexSrc.indexOf('registerProvider(')
  ok(i > 0, '没找到 registerProvider 调用')
  ok(indexSrc.slice(Math.max(0, i - 400), i).includes('ctx.effect'), '未用 ctx.effect')
})
t('skills 服务缺失时静默降级', () => {
  ok(/ctx\.skills\s*\?|if\s*\(ctx\.skills\)|ctx\.skills\?\./.test(indexSrc), '没有存在性检查')
})
t('注册失败不影响其余功能（有 try/catch）', () => {
  // 整个 skill 注册段落在 try 里
  const i = indexSrc.indexOf('自带 skill')
  ok(i > 0, '没找到 skill 注册段注释')
  const seg = indexSrc.slice(i, i + 1200)
  ok(seg.includes('try'), '缺 try')
  ok(seg.includes('catch'), '缺 catch')
})

/* ================= 7. 不重复注册用户自装 ================= */
console.log('\n=== 7. 与用户自装 skill 的关系 ===')
t('rank 600 低于默认（用户自装优先）', () => {
  for (const s of listed) ok(s.rank >= 500, `${s.name} rank 太低会盖住用户自装`)
})

console.log(`\n${'='.repeat(55)}`)
console.log(`PASS ${pass}   FAIL ${fail}`)
process.exit(fail === 0 ? 0 : 1)
