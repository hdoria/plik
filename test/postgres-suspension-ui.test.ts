// Suspending and reactivating an account from People and roles in Chromium, on the built server (out/): the owner reads
// what stops and what stays, both of the member's pages close at once, nobody can pick them any more while their name
// stays on what they wrote, and the link of the reactivation lets them in on a new device. With the keyboard, in the
// dark and on a 390 px phone too.
// Needs `npm run build`, Chromium (Playwright) and Docker: runs only with POSTGRES_PROOF=1.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PostgresPeople } from '../src/core/postgres/people'
import { firstNavigation, reloadToPrepare } from './helpers/first-navigation'
import { skipFirstSetup } from './helpers/first-setup'
import { pageErrors } from './helpers/page-errors'
import { pastTheEdge } from './helpers/past-the-edge'
import { cleanProof, connection, discardRevocations, ensureRoot, ensureServer, freePort, proofInstallation, type ProofInstallation } from './helpers/postgres-proof'

const PROOF = process.env['POSTGRES_PROOF'] === '1'
const BUILT = join(import.meta.dirname, '..', 'out', 'main', 'server.js')
const ready = PROOF && (process.env['GITHUB_ACTIONS'] === 'true' || (existsSync(BUILT) && existsSync(chromium.executablePath())))
const FIELD = '.composer__field textarea'

// The server refuses the reload and gives its page to sign in, which says that this device was signed out. Only then is
// the field counted: in the app it comes with the state, which the load doesn't wait for, so where the state is slow
// someone who got in has none yet either.
const staysOutside = async (page: Page): Promise<void> => {
  const answer = await reloadToPrepare(page)
  expect(answer?.status()).toBe(401)
  await page.getByRole('status').getByText('Este aparelho foi desconectado. Entre de novo para usar.', { exact: true }).waitFor()
  await expect(page.locator(FIELD).count()).resolves.toBe(0)
}

describe.skipIf(!ready)('suspending an account in the browser on PostgreSQL', () => {
  let root = ''
  let db: ProofInstallation
  let admin: pg.Pool
  let browser: Browser
  let server: ChildProcess | undefined
  let data = ''
  let revocations = ''
  let port = 0
  const contexts: BrowserContext[] = []
  const url = (): string => `http://127.0.0.1:${port}`
  const env = (): NodeJS.ProcessEnv => {
    const c = connection(db, 'admin')
    const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('TUCANO_') && !/OPENAI|GEMINI/.test(name)))
    return {
      ...kept, TUCANO_DATA: data, TUCANO_REVOCATIONS: revocations, TUCANO_HOST: '127.0.0.1', TUCANO_PORT: String(port), TUCANO_LOCALE: 'pt',
      TUCANO_DATABASE_URL: `postgres://${c.user}:${c.password}@${c.host}:${c.port}/${c.database}`, TUCANO_INSTALLATION_ID: db.identity.id, TUCANO_INSTALLATION_NAME: 'Pomar'
    }
  }
  const cli = (...args: string[]): string => execFileSync(process.execPath, [BUILT, ...args], { env: env(), encoding: 'utf8', timeout: 60_000 })

  beforeAll(async () => {
    root = join(mkdtempSync(join(tmpdir(), 'pg-suspend-ui-')), 'proof')
    mkdirSync(root)
    const { path, id } = ensureRoot(root)
    db = proofInstallation(path, id, 'empty', { id: randomUUID(), port: await freePort() }, { adminPassword: randomBytes(24).toString('hex'), appPassword: '', serverKey: randomBytes(32).toString('base64') })
    await ensureServer(db)
    admin = new pg.Pool(connection(db, 'admin'))
    admin.on('error', () => undefined)
    data = mkdtempSync(join(tmpdir(), 'pg-suspend-ui-data-'))
    revocations = mkdtempSync(join(tmpdir(), 'pg-suspend-ui-registry-'))
    writeFileSync(join(data, 'server.key'), db.secrets.serverKey, { mode: 0o600 })
    port = await freePort()
    cli('owner', 'Ana Ficticia')
    let out = ''
    server = spawn(process.execPath, [BUILT], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] })
    for (const stream of [server.stdout!, server.stderr!]) stream.on('data', (d: Buffer) => (out += d.toString()))
    for (const end = Date.now() + 60_000; !/Tucano server: http/.test(out); await new Promise((r) => setTimeout(r, 100))) {
      if (server.exitCode !== null || Date.now() > end) throw new Error(`The server did not start:\n${out}`)
    }
    browser = await chromium.launch({ headless: true })
  }, 300_000)

  afterAll(async () => {
    await browser?.close()
    if (server && server.exitCode === null) {
      const exited = new Promise((r) => server!.once('exit', r))
      server.kill('SIGTERM')
      await exited
    }
    await admin?.end()
    if (root && existsSync(join(root, 'proof.json'))) await cleanProof(root)
    if (revocations) discardRevocations(revocations)
  }, 120_000)

  const errors: (() => string[])[] = []
  const context = async (width = 1280): Promise<Page> => {
    const ctx = await browser.newContext({ locale: 'pt-BR', viewport: { width, height: 860 }, serviceWorkers: 'block', colorScheme: 'light' })
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url() })
    await ctx.route('**/*', (route) => (new URL(route.request().url()).origin === url() ? route.continue() : route.abort()))
    contexts.push(ctx)
    const page = await ctx.newPage()
    page.setDefaultTimeout(20_000)
    errors.push(pageErrors(page))
    return page
  }
  const pairWith = async (page: Page, link: string): Promise<void> => {
    await firstNavigation(page, link)
    await Promise.all([page.waitForURL(`${url()}/`), page.locator('form[action="./pair"] button').click()])
    // The owner's first time here, and nobody else's.
    const setup = page.locator('.first-setup')
    await setup.or(page.locator(FIELD)).waitFor()
    if ((await setup.count()) > 0) {
      await skipFirstSetup(page)
    }
    await page.locator(FIELD).waitFor()
  }
  const card = (page: Page, title: string) => page.locator('.card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const fits = async (page: Page, what: string): Promise<void> => {
    const past = await pastTheEdge(page, { parts: '.people-roles .table__row, [role=dialog]' })
    expect({ past, what }).toStrictEqual({ past: [], what })
    expect(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.modal__card, [role=dialog]')].every((el) => el.scrollWidth <= el.clientWidth + 1)), what).toBe(true)
  }
  const focus = (page: Page): Promise<string> => page.evaluate(() => {
    const at = document.activeElement as HTMLElement
    return at.dataset['suspended'] ? `suspended ${at.dataset['suspended']}` : at.dataset['person'] ? `person ${at.dataset['person']}` : at.getAttribute('aria-label') ?? at.innerText.trim()
  })

  it('closes the member’s pages, takes them out of every list and gives them a new way in', async () => {
    const owner = await context()
    await pairWith(owner, `${url()}/?code=${/\?code=([\w-]+)/.exec(cli('pair'))![1]!}`)
    const people = new PostgresPeople(admin)
    const invite = await people.createInvite((await people.people()).find((p) => p.role === 'owner')!, { role: 'member' })
    const member = await context()
    await firstNavigation(member, `${url()}/?invite=${invite.code}`)
    await member.locator('#name').fill('Bruno Ficticio')
    await Promise.all([member.waitForURL(`${url()}/`), member.locator('form[action="./join"] button').click()])
    await member.locator(FIELD).waitFor()
    const second = await member.context().newPage()
    await firstNavigation(second, `${url()}/`)
    await second.locator(FIELD).waitFor()
    await member.locator(FIELD).fill('Fechei a planilha de maio')
    await member.locator(FIELD).press('Enter')
    await owner.getByText('Fechei a planilha de maio', { exact: true }).waitFor()
    await owner.locator('.joined-card').getByRole('button', { name: 'Fechar', exact: true }).click()
    const mentions = async (): Promise<number> => {
      await owner.locator(FIELD).fill('@bru')
      await owner.waitForTimeout(300)
      const found = await owner.locator('.mention-menu__item').filter({ hasText: 'Bruno' }).count()
      await owner.locator(FIELD).fill('')
      return found
    }
    expect(await mentions()).toBe(1)

    await owner.getByRole('button', { name: 'Pessoas e papéis' }).click()
    const bruno = owner.locator('[data-person="Bruno Ficticio"]')
    const gone = owner.locator('[data-suspended="Bruno Ficticio"]')
    const suspend = bruno.getByRole('button', { name: 'Suspender' })
    const asked = owner.getByRole('dialog', { name: 'Suspender a conta de Bruno Ficticio?' })
    await suspend.waitFor()
    // The owner's own row offers none.
    expect(await owner.locator('[data-person="Ana Ficticia"]').getByRole('button', { name: 'Suspender' }).count()).toBe(0)
    // With the keyboard: the safe answer has the focus, and Escape gives it back.
    await suspend.focus()
    await owner.keyboard.press('Enter')
    await asked.waitFor()
    for (const said of [/aparelhos são desconectados/, /respostas de agentes .* interrompidas/, /rotinas dela ficam pausadas/, /equipes, as conversas, as tarefas .* ficam guardados/]) expect(await asked.innerText()).toMatch(said)
    expect(await focus(owner)).toBe('Cancelar')
    await owner.keyboard.press('Escape')
    await asked.waitFor({ state: 'detached' })
    await expect.poll(() => focus(owner)).toBe('Suspender Bruno Ficticio')
    expect(await member.locator(FIELD).isVisible()).toBe(true)

    await owner.keyboard.press('Enter')
    await asked.getByRole('button', { name: 'Suspender conta' }).click()
    for (const page of [member, second]) await page.getByText(/^Este aparelho foi desconectado de /).waitFor()
    await gone.waitFor()
    await bruno.waitFor({ state: 'detached' })
    await expect.poll(() => focus(owner)).toBe('suspended Bruno Ficticio')
    expect(await gone.innerText()).toMatch(/Sem acesso\. Rotinas pausadas\.[\s\S]*Suspensa/)
    await expect.poll(() => card(owner, 'Atividade').innerText()).toMatch(/Ana Ficticia suspendeu a conta de Bruno Ficticio/)
    expect(await card(owner, 'Quem saiu').innerText()).not.toContain('Bruno Ficticio')
    // On a page that was already open, what they wrote keeps their name.
    await owner.locator('.sidebar .channel-row').getByText('geral', { exact: true }).click()
    const wrote = owner.locator('.message, .msg, [data-message-id]').filter({ hasText: 'Fechei a planilha de maio' }).first()
    expect(await wrote.innerText()).toContain('Bruno Ficticio')
    await owner.getByRole('button', { name: 'Pessoas e papéis' }).click()
    // A reload of the old tab stays outside.
    await staysOutside(second)

    // Not to be put in a team or a channel, or called.
    await card(owner, 'Equipes').getByRole('button', { name: 'Nova equipe' }).click()
    await owner.getByLabel('Nome da equipe').fill('Vendas')
    await owner.getByRole('button', { name: 'Criar equipe' }).click()
    const team = owner.locator('.team-dialog')
    await team.getByRole('button', { name: 'Adicionar pessoas' }).click()
    // Only the open list says this, and only while it offers nobody. With Bruno in it, their name would be here instead.
    await expect.poll(async () => await team.getByRole('tabpanel').innerText()).toBe('Todo mundo que você pode adicionar já está nesta equipe.')
    await reloadToPrepare(owner)
    await owner.locator('.sidebar button[title^="Novo canal"]').click()
    await owner.locator('.modal').getByText('Quem lê', { exact: true }).waitFor()
    expect(await owner.locator('.modal').innerText()).not.toContain('Bruno')
    await owner.keyboard.press('Escape')
    await owner.locator('.sidebar .channel-row').getByText('geral', { exact: true }).click()
    expect(await mentions()).toBe(0)
    const message = owner.locator('.message, .msg, [data-message-id]').filter({ hasText: 'Fechei a planilha de maio' }).first()
    expect(await message.innerText()).toContain('Bruno Ficticio')

    // On a phone, in the dark.
    await owner.getByRole('button', { name: 'Pessoas e papéis' }).click()
    await card(owner, 'Aparência').getByRole('radio', { name: 'Escuro' }).click()
    await owner.setViewportSize({ width: 390, height: 844 })
    await gone.scrollIntoViewIfNeeded()
    await fits(owner, 'the suspended accounts')
    await gone.getByRole('button', { name: 'Reativar Bruno Ficticio' }).click()
    const ready_ = owner.getByRole('dialog', { name: 'Bruno Ficticio já pode entrar' })
    await ready_.waitFor()
    await fits(owner, 'the new link')
    expect(await focus(owner)).toBe('Link de acesso de Bruno Ficticio')
    expect(await ready_.innerText()).toMatch(/rotinas de Bruno Ficticio continuam pausadas/)
    const link = await ready_.getByRole('textbox').inputValue()
    await ready_.getByRole('button', { name: 'Copiar' }).click()
    await ready_.getByText('Copiado').waitFor()
    expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(link)
    await ready_.getByRole('button', { name: 'Pronto' }).click()
    await bruno.waitFor()
    await gone.waitFor({ state: 'detached' })
    await expect.poll(() => focus(owner)).toBe('person Bruno Ficticio')
    await expect.poll(() => card(owner, 'Atividade').innerText()).toMatch(/reativou a conta/)

    // The old browser stays out until its own link, which works once.
    await staysOutside(member)
    const device = await context()
    await pairWith(device, link)
    await device.getByText('Fechei a planilha de maio', { exact: true }).waitFor()
    expect(errors.flatMap((ofPage) => ofPage())).toEqual([])
  }, 180_000)
})
