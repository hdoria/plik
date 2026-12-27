import { readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vitest'
import { bootScreen } from '../src/shared/boot-screen'

describe('the opening screen', () => {
  it('has the Tuca at work, what is happening, a bar, and the slow-connection word (hidden until it is slow)', () => {
    const html = bootScreen({ title: 'Carregando seu Tucano', slow: 'Está demorando mais que o normal.' })
    expect(html).toContain('class="boot-wait"')
    expect(html).toContain('role="status"')
    expect(html).toContain('avatar--tuca is-busy') // his beak goes, as when he works
    expect(html).toContain('<p class="boot-wait__title">Carregando seu Tucano</p>')
    expect(html).toContain('class="boot-wait__bar"')
    expect(html).toContain('<p class="boot-wait__slow">Está demorando mais que o normal.</p>')
    expect(bootScreen({ title: 't', slow: 's', fade: false })).toContain('class="boot-wait boot-wait--now"')
  })

  it('has the slow-connection word come in by itself, once the class says it is slow', () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf-8')
    expect(css).toMatch(/\.boot-wait__slow \{[^}]*opacity: 0;[^}]*transition: opacity /u)
    expect(css).toMatch(/\.boot-wait\.is-slow \.boot-wait__slow \{\s+opacity: 1;/u)
  })

  it("keeps the slow-connection word from a screen reader until it is slow: see-through alone, it's read from the start", () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf-8')
    expect(css).toMatch(/\.boot-wait__slow \{[^}]*visibility: hidden;[^}]*transition: opacity [^;]*, visibility /u)
    expect(css).toMatch(/\.boot-wait\.is-slow \.boot-wait__slow \{[^}]*visibility: visible;/u)
  })

  it('escapes its texts', () => {
    const html = bootScreen({ title: '<b>"x" & y</b>', slow: '<script>' })
    expect(html).toContain('&lt;b&gt;&quot;x&quot; &amp; y&lt;/b&gt;')
    expect(html).not.toContain('<script>')
  })

  it("has a company's own icon in the toucan's place, and the toucan as ever without one", () => {
    const html = bootScreen({ title: 't', slow: 's', icon: '/os/brand/icon.png?v=a_1' })
    expect(html).toContain('<span class="boot-wait__icon" style="background-image:url(&quot;/os/brand/icon.png?v=a_1&quot;)" aria-hidden="true"></span><p class="boot-wait__title">')
    expect(html).not.toContain('avatar--tuca')
    expect(html).not.toContain('<img')
    expect(bootScreen({ title: 't', slow: 's', icon: null })).toBe(bootScreen({ title: 't', slow: 's' }))
  })

  it("gives the icon the toucan's size before it comes: an empty box has none of its own", () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf-8')
    expect(bootScreen({ title: 't', slow: 's' })).toContain('width="64" height="64"')
    expect(css).toMatch(/\.boot-wait__icon \{\s+width: 64px;\s+height: 64px;/u)
  })

  it("keeps the icon's address inside its attribute and its string of CSS", () => {
    const address = `/a.png" onclick="x()"><script>y()</script>&quot;);color:red;b:url("//evil.example/b.png\\")\n}`
    const { document } = parseHTML(bootScreen({ title: 't', slow: 's', icon: address }))
    const icon = document.querySelector('.boot-wait')!.firstElementChild!
    expect([...icon.getAttributeNames()]).toStrictEqual(['class', 'style', 'aria-hidden'])
    expect(document.querySelector('script')).toBeNull()
    // One string of CSS from end to end, and the same address when it is read back.
    const inside = /^background-image:url\("(?<address>(?:[^"\\\n]|\\[0-9a-f]+ )*)"\)$/u.exec(icon.getAttribute('style') ?? '')?.groups?.address
    expect(inside?.replaceAll(/\\(?<code>[0-9a-f]+) /gu, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))).toBe(address)
  })
})
