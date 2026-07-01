// 密闭空间发疯小人（由 crazy-people 的 Vue 版移植）
// 游戏逻辑直接复用 game/ 下的纯 JS 模块；渲染改为 Canvas 2D 逐帧重绘；
// 控制面板 / 事件播报 / 成就 / 图鉴用 WXML 覆盖层，数据用节流 setData 刷新。

import {
  ROOM,
  DECOR,
  MOOD_LEVELS,
  CHAOS_LEVELS,
  MADMAN_FACES,
  MADMAN_VARIANTS,
  NPC_VARIANTS,
  NPC_PANIC_FACE,
  CAT_FACES,
  GUARD_FACE,
  GUARD_PIN_FACE,
  SANITY,
  ACHIEVEMENTS,
  CHARACTER_GUIDE
} from '../../game/constants.js'
import {
  world,
  tick,
  resetWorld,
  addMadman,
  addNpc,
  addObject,
  spawnCat,
  spawnGuard,
  increaseChaos,
  consumeToast,
  spawnAt,
  moveObject,
  shooActor,
  calmActor,
  speedUpActor,
  removeActor
} from '../../game/world.js'
import { soundState, toggleSound, closeSound } from '../../game/sound.js'

const PLACE_KINDS = [
  { key: 'object', label: '物体' },
  { key: 'npc', label: '路人' },
  { key: 'madman', label: '疯子' },
  { key: 'cat', label: '猫' },
  { key: 'guard', label: '保安' }
]

Page({
  data: {
    running: true,
    soundOn: false,
    placeKind: 'object',
    placeKinds: PLACE_KINDS,
    chaosLevel: 1,
    chaosName: '平静',
    moodEmoji: '🟢',
    madmen: 0,
    panicking: 0,
    smashed: 0,
    news: [],
    lastNewsId: '',
    menu: { show: false, left: 0, top: 0 },
    toast: { show: false, emoji: '', name: '' },
    showGuide: false,
    guide: CHARACTER_GUIDE,
    achievements: [],
    achieveTotal: ACHIEVEMENTS.length
  },

  // —— 运行时状态 ——
  canvas: null,
  ctx: null,
  cssW: 0,
  cssH: 0,
  rectLeft: 0,
  rectTop: 0,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  dpr: 1,
  bgCanvas: null, // 预渲染的静态房间背景（离屏）
  bgReady: false,
  _font: null, // 当前 canvas 字体缓存，减少重复设置开销
  rafId: 0,
  lastNow: 0,
  uiCounter: 0,
  dragId: null,
  toastTimer: null,

  onLoad() {
    resetWorld()
    soundState.enabled = false
    this.setData({ soundOn: false })
  },

  onReady() {
    const query = wx.createSelectorQuery()
    query
      .select('#crazyCanvas')
      .fields({ node: true, size: true, rect: true })
      .exec((res) => {
        const info = res[0]
        if (!info || !info.node) return
        const canvas = info.node
        const dpr = wx.getSystemInfoSync().pixelRatio || 1
        canvas.width = info.width * dpr
        canvas.height = info.height * dpr
        const ctx = canvas.getContext('2d')
        ctx.scale(dpr, dpr)

        this.canvas = canvas
        this.ctx = ctx
        this.dpr = dpr
        this.cssW = info.width
        this.cssH = info.height
        this.rectLeft = info.left
        this.rectTop = info.top

        // 房间整体等比缩放居中（letterbox）
        this.scale = Math.min(info.width / ROOM.width, info.height / ROOM.height)
        this.offsetX = (info.width - ROOM.width * this.scale) / 2
        this.offsetY = (info.height - ROOM.height * this.scale) / 2

        // 静态房间 + 装饰只画一次到离屏画布，之后每帧直接贴图，省去逐帧渐变/网格/装饰绘制
        this.buildBackground()

        this.lastNow = 0
        this.rafId = canvas.requestAnimationFrame((t) => this.loop(t))
      })
  },

  // 预渲染静态背景到离屏画布（仅房间结构，不含 emoji 装饰——OffscreenCanvas 可能不支持 emoji fillText）
  buildBackground() {
    if (typeof wx.createOffscreenCanvas !== 'function') {
      this.bgReady = false
      return
    }
    const s = this.scale * this.dpr
    const pw = Math.max(1, Math.round(ROOM.width * s))
    const ph = Math.max(1, Math.round(ROOM.height * s))
    try {
      const off = wx.createOffscreenCanvas({ type: '2d', width: pw, height: ph })
      const octx = off.getContext('2d')
      octx.scale(s, s)
      // 仅绘制纯矢量房间结构（渐变/线条/矩形），不绘制 emoji 装饰
      this.drawRoom(octx)
      this.bgCanvas = off
      this.bgReady = true
    } catch (e) {
      console.warn('[crazy] 离屏背景构建失败，降级为逐帧绘制', e)
      this.bgReady = false
    }
  },

  onUnload() {
    if (this.rafId && this.canvas) this.canvas.cancelAnimationFrame(this.rafId)
    if (this.toastTimer) clearTimeout(this.toastTimer)
    closeSound()
  },

  // —— 主循环 ——
  loop(now) {
    const dt = this.lastNow ? Math.min((now - this.lastNow) / 1000, 0.05) : 0
    this.lastNow = now

    if (this.data.running) tick(dt)
    this.render(now)

    // 成就弹窗
    if (world.pendingToast) {
      const t = consumeToast()
      if (t) this.showToast(t)
    }

    // 节流刷新面板数据
    if (++this.uiCounter >= 12) {
      this.uiCounter = 0
      this.syncUI()
    }

    this.rafId = this.canvas.requestAnimationFrame((t) => this.loop(t))
  },

  syncUI() {
    const madmen = world.actors.filter((a) => a.kind === 'madman').length
    const panicking = world.actors.filter((a) => a.kind === 'npc' && a.state === 'panic').length
    // 事件播报取最近若干条（world.news 最新在末尾）
    const news = world.news.slice(-14)
    const lastNewsId = news.length ? `news-${news[news.length - 1].id}` : ''
    this.setData({
      chaosLevel: world.chaosLevel,
      chaosName: (CHAOS_LEVELS[world.chaosLevel] || {}).name || '',
      moodEmoji: (MOOD_LEVELS[world.mood] || {}).emoji || '🟢',
      madmen,
      panicking,
      smashed: world.stats.smashed,
      news,
      lastNewsId,
      achievements: world.achievements.slice()
    })
  },

  showToast(def) {
    this.setData({ toast: { show: true, emoji: def.emoji, name: def.name } })
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => {
      this.setData({ 'toast.show': false })
    }, 1800)
  },

  // —— 坐标换算 ——
  toWorld(clientX, clientY) {
    return {
      x: (clientX - this.rectLeft - this.offsetX) / this.scale,
      y: (clientY - this.rectTop - this.offsetY) / this.scale
    }
  },

  toScreen(x, y) {
    return {
      left: this.offsetX + x * this.scale,
      top: this.offsetY + y * this.scale
    }
  },

  // —— 上帝之手交互 ——
  onTouchStart(e) {
    const t = e.touches[0]
    const p = this.toWorld(t.clientX, t.clientY)

    // 菜单开着：先关闭，不做其它
    if (this.data.menu.show) {
      this.setData({ 'menu.show': false })
      return
    }

    // 先命中角色 → 弹操作菜单
    let hitActor = null
    let bestD = Infinity
    for (const a of world.actors) {
      const r = (a.size || 40) * 0.6
      const d = Math.hypot(a.x - p.x, a.y - p.y)
      if (d <= r && d < bestD) {
        bestD = d
        hitActor = a
      }
    }
    if (hitActor) {
      const s = this.toScreen(hitActor.x, hitActor.y)
      this.menuTargetId = hitActor.id
      this.setData({
        menu: {
          show: true,
          left: Math.max(8, Math.min(this.cssW - 150, s.left - 75)),
          top: Math.max(8, s.top - 80)
        }
      })
      return
    }

    // 再命中未破碎物体 → 拖拽
    for (const o of world.objects) {
      if (o.broken) continue
      const r = (o.size || 44) * 0.6
      if (Math.hypot(o.x - p.x, o.y - p.y) <= r) {
        this.dragId = o.id
        return
      }
    }

    // 空地：墙面以下才生成
    if (p.y < ROOM.wallHeight) return
    spawnAt(this.data.placeKind, p.x, p.y)
  },

  onTouchMove(e) {
    if (this.dragId == null) return
    const t = e.touches[0]
    const p = this.toWorld(t.clientX, t.clientY)
    moveObject(this.dragId, p.x, p.y)
  },

  onTouchEnd() {
    this.dragId = null
  },

  onMenuAction(e) {
    const action = e.currentTarget.dataset.action
    const id = this.menuTargetId
    if (id != null) {
      if (action === 'shoo') shooActor(id)
      else if (action === 'calm') calmActor(id)
      else if (action === 'speed') speedUpActor(id)
      else if (action === 'remove') removeActor(id)
    }
    this.setData({ 'menu.show': false })
  },

  // —— 控制面板 ——
  onAddMadman() { addMadman() },
  onAddNpc() { addNpc() },
  onAddObject() { addObject() },
  onAddCat() { spawnCat() },
  onAddGuard() { spawnGuard() },
  onChaos() { increaseChaos() },
  onToggleRun() { this.setData({ running: !this.data.running }) },
  onReset() {
    resetWorld()
    this.setData({ running: true })
    this.syncUI()
  },
  onToggleSound() {
    const enabled = toggleSound()
    this.setData({ soundOn: enabled })
  },
  onSelectKind(e) {
    this.setData({ placeKind: e.currentTarget.dataset.kind })
  },
  onOpenGuide() { this.setData({ showGuide: true }) },
  onCloseGuide() { this.setData({ showGuide: false }) },
  noop() {},

  // —— 绘制 ——
  render(now) {
    const ctx = this.ctx
    if (!ctx) return
    const t = now / 1000

    // 画布整体清底（房间外的深色）
    ctx.fillStyle = '#17131f'
    ctx.fillRect(0, 0, this.cssW, this.cssH)

    ctx.save()
    ctx.translate(this.offsetX, this.offsetY)
    ctx.scale(this.scale, this.scale)
    // 屏幕震动（房间内偏移）
    ctx.translate(world.shakeX || 0, world.shakeY || 0)

    // 裁剪到房间范围
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, ROOM.width, ROOM.height)
    ctx.clip()

    // 静态背景：优先贴离屏预渲染图，降级时才逐帧绘制
    if (this.bgReady) {
      ctx.drawImage(this.bgCanvas, 0, 0, ROOM.width, ROOM.height)
      this._font = null
    } else {
      this.drawRoom(ctx)
    }
    // emoji 装饰始终在主 Canvas 上绘制（OffscreenCanvas 可能不支持 emoji fillText）
    this.drawDecor(ctx, 'wall')
    this.drawDecor(ctx, 'floor')
    this.drawMarks(ctx)
    this.drawObjects(ctx)
    this.drawActors(ctx, t)
    this.drawDebris(ctx)
    this.drawEffects(ctx)
    this.drawDoom(ctx, t)

    ctx.restore()
    ctx.restore()
  },

  drawRoom(ctx) {
    const W = ROOM.width
    const H = ROOM.height
    const wallH = ROOM.wallHeight
    // 氛围底色
    ctx.fillStyle = (MOOD_LEVELS[world.mood] || {}).bg || '#2b2620'
    ctx.fillRect(0, 0, W, H)

    // 墙面（纯色，省去渐变开销）
    ctx.fillStyle = '#6e5c84'
    ctx.fillRect(0, 0, W, wallH)
    // 墙纸竖条
    ctx.fillStyle = 'rgba(99,81,116,0.35)'
    for (let x = 0; x < W; x += 52) {
      ctx.fillRect(x + 26, 0, 26, wallH)
    }

    // 踢脚线
    ctx.fillStyle = '#3a2c1e'
    ctx.fillRect(0, wallH, W, 10)

    // 地板
    ctx.fillStyle = '#d9b380'
    ctx.fillRect(0, wallH + 10, W, H - wallH - 10)
    // 地板横纹
    ctx.strokeStyle = 'rgba(0,0,0,0.06)'
    ctx.lineWidth = 2
    for (let y = wallH + 10; y < H; y += 46) {
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(W, y)
      ctx.stroke()
    }
    // 地板竖纹（降低密度，每 240px 一条）
    ctx.strokeStyle = 'rgba(120,72,20,0.18)'
    for (let x = 0; x < W; x += 240) {
      ctx.beginPath()
      ctx.moveTo(x, wallH + 10)
      ctx.lineTo(x, H)
      ctx.stroke()
    }

    // 中央地毯（纯色椭圆，省去径向渐变开销）
    ctx.save()
    ctx.globalAlpha = 0.55
    const rx = W * 0.23
    const ry = H * 0.23
    const cx = W / 2
    const cy = H * 0.58
    ctx.fillStyle = '#8f3423'
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.lineWidth = 8
    ctx.strokeStyle = '#e8c17a'
    ctx.stroke()
    ctx.restore()
  },

  drawDecor(ctx, layer) {
    for (const d of DECOR) {
      if (d.layer !== layer) continue
      this.drawEmoji(ctx, d.emoji, d.fx * ROOM.width, d.fy * ROOM.height, d.size, {
        alpha: layer === 'floor' ? 0.95 : 1
      })
    }
  },

  drawMarks(ctx) {
    for (const mk of world.marks) {
      this.drawEmoji(ctx, mk.emoji, mk.x, mk.y, 24, {
        alpha: 0.5,
        rotate: (mk.rot * Math.PI) / 180
      })
    }
  },

  drawObjects(ctx) {
    for (const o of world.objects) {
      const glyph = o.broken ? o.brokenEmoji : o.emoji
      let dx = 0
      let rot = 0
      if (o.broken) {
        rot = (-12 * Math.PI) / 180
      } else if (o.shakeTimer > 0) {
        dx = Math.sin(o.shakeTimer * 60) * 5
      }
      this.drawEmoji(ctx, glyph, o.x + dx, o.y, o.size, {
        rotate: rot,
        alpha: o.broken ? 0.75 : 1
      })

      if (!o.broken) {
        // 血条
        if (o.hp < o.maxHp) {
          const ratio = Math.max(0, o.hp) / o.maxHp
          this.drawBar(ctx, o.x, o.y - o.size * 0.5 - 8, ratio, '#40c057')
        }
        // 特殊道具标签
        if (o.label) {
          this.drawPill(ctx, o.x, o.y + o.size * 0.5 + 6, o.label, '#1971c2')
        }
      }
    }
  },

  drawActors(ctx, t) {
    // 疯子/保安在上层，这里统一按数组顺序绘制即可
    for (const a of world.actors) {
      const face = this.faceOf(a)
      const size = a.size || 40
      let dx = 0
      let rot = 0
      let scale = 1
      const seed = a.id || 1

      if (a.kind === 'madman') {
        if (a.state === 'scream') {
          scale = 1.25
          rot = Math.sin(t * 40 + seed) * 0.14
        } else if (a.state === 'smash') {
          scale = 1.2
          rot = -0.18
        } else if (a.state === 'stunned' || a.pinned) {
          rot = Math.sin(t * 8 + seed) * 0.17
        } else {
          rot = Math.sin(t * 15 + seed) * 0.1
        }
      } else if (a.kind === 'npc') {
        if (a.state === 'panic') dx = Math.sin(t * 50 + seed) * 2
      } else if (a.kind === 'cat') {
        rot = Math.sin(t * 20 + seed) * 0.1
      }

      this.drawEmoji(ctx, face, a.x + dx, a.y, size, { rotate: rot, scale })

      // 理智条（疯子/NPC）
      if (a.kind === 'madman' || a.kind === 'npc') {
        const ratio = Math.max(0, Math.min(1, a.sanity / SANITY.max))
        const color = a.kind === 'madman' ? '#f03e3e' : '#4dabf7'
        this.drawBar(ctx, a.x, a.y - size * 0.5 - 8, ratio, color)
      }

      // 头顶状态图标
      const icon = this.statusIconOf(a)
      if (icon) {
        this.drawEmoji(ctx, icon, a.x + 12, a.y - size * 0.5 - 16, size * 0.5, {})
      }

      // 身份标签
      const tag = this.tagOf(a)
      if (tag) {
        this.drawPill(ctx, a.x, a.y + size * 0.5 + 6, tag.text, tag.color)
      }

      // 气泡
      if (a.bubble) {
        this.drawBubble(ctx, a.x, a.y - size * 0.6 - 22, a.bubble)
      }
    }
  },

  drawDebris(ctx) {
    for (const d of world.debris) {
      this.drawEmoji(ctx, d.emoji, d.x, d.y, 20, {
        rotate: (d.rot * Math.PI) / 180,
        alpha: d.life
      })
    }
  },

  drawEffects(ctx) {
    for (const fx of world.effects) {
      const p = 1 - Math.max(0, fx.ttl) / 0.5 // 0→1
      const alpha = p < 0.3 ? p / 0.3 : Math.max(0, 1 - (p - 0.3) / 0.7)
      const scale = 0.4 + p * 1.2
      this.drawEmoji(ctx, fx.emoji, fx.x, fx.y - 18 * p, 34, { alpha, scale })
    }
  },

  drawDoom(ctx, t) {
    if (!((CHAOS_LEVELS[world.chaosLevel] || {}).doomsday)) return
    const cx = ROOM.width / 2
    const cy = ROOM.height / 2
    const grad = ctx.createRadialGradient(cx, cy, ROOM.width * 0.15, cx, cy, ROOM.width * 0.55)
    const pulse = 0.6 + 0.4 * (0.5 + 0.5 * Math.sin(t * 3))
    grad.addColorStop(0, 'rgba(150,0,0,0)')
    grad.addColorStop(1, `rgba(150,0,0,${0.35 * pulse})`)
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, ROOM.width, ROOM.height)
  },

  // —— 绘制工具 ——
  drawEmoji(ctx, emoji, x, y, size, opts) {
    if (!emoji) return
    const o = opts || {}
    const font = `${size}px sans-serif`
    const transformed = o.rotate || (o.scale && o.scale !== 1) || (o.alpha != null && o.alpha !== 1)
    if (transformed) {
      ctx.save()
      if (o.alpha != null) ctx.globalAlpha = o.alpha
      ctx.translate(x, y)
      if (o.rotate) ctx.rotate(o.rotate)
      if (o.scale && o.scale !== 1) ctx.scale(o.scale, o.scale)
      ctx.font = font
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(emoji, 0, 0)
      ctx.restore()
      this._font = null // restore 后字体被还原，缓存作废
      return
    }
    // 非变换的常见情况：跳过 save/restore，并缓存字体设置
    if (this._font !== font) {
      ctx.font = font
      this._font = font
    }
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(emoji, x, y)
  },

  // 头顶小血条 / 理智条
  drawBar(ctx, cx, y, ratio, fillColor) {
    const w = 34
    const h = 5
    const x = cx - w / 2
    ctx.save()
    ctx.fillStyle = 'rgba(0,0,0,0.28)'
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = fillColor
    ctx.fillRect(x, y, w * Math.max(0, Math.min(1, ratio)), h)
    ctx.restore()
  },

  // 底部彩色标签
  drawPill(ctx, cx, topY, text, bg) {
    ctx.save()
    ctx.font = '11px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    const padX = 5
    const tw = ctx.measureText(text).width
    const w = tw + padX * 2
    const h = 15
    const x = cx - w / 2
    ctx.fillStyle = bg
    this.roundRect(ctx, x, topY, w, h, 6)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.fillText(text, cx, topY + 2)
    ctx.restore()
  },

  // 对话气泡
  drawBubble(ctx, cx, bottomY, text) {
    ctx.save()
    ctx.font = '12px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const padX = 7
    const tw = Math.min(160, ctx.measureText(text).width)
    const w = tw + padX * 2
    const h = 20
    const x = cx - w / 2
    const y = bottomY - h
    ctx.fillStyle = 'rgba(255,255,255,0.95)'
    this.roundRect(ctx, x, y, w, h, 8)
    ctx.fill()
    ctx.fillStyle = '#333'
    ctx.fillText(text, cx, y + h / 2)
    ctx.restore()
  },

  roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, h / 2, w / 2)
    ctx.beginPath()
    ctx.moveTo(x + radius, y)
    ctx.arcTo(x + w, y, x + w, y + h, radius)
    ctx.arcTo(x + w, y + h, x, y + h, radius)
    ctx.arcTo(x, y + h, x, y, radius)
    ctx.arcTo(x, y, x + w, y, radius)
    ctx.closePath()
  },

  // —— 外观映射（对应 Actor.vue）——
  faceOf(a) {
    if (a.kind === 'madman') {
      const faces = (MADMAN_VARIANTS[a.variant] && MADMAN_VARIANTS[a.variant].faces) || MADMAN_FACES
      return faces[a.state] || faces.walk || MADMAN_FACES.walk
    }
    if (a.kind === 'cat') return CAT_FACES[a.state] || CAT_FACES.walk
    if (a.kind === 'guard') return a.state === 'pin' ? GUARD_PIN_FACE : GUARD_FACE
    return a.state === 'panic' ? NPC_PANIC_FACE : a.face
  },

  tagOf(a) {
    if (a.kind === 'madman') {
      return { text: `疯子·${(MADMAN_VARIANTS[a.variant] || {}).label || ''}`, color: '#e03131' }
    }
    if (a.kind === 'guard') return { text: '保安', color: '#1971c2' }
    if (a.kind === 'cat') return null
    const v = NPC_VARIANTS[a.variant]
    if (v && a.variant !== 'normal') return { text: v.label, color: '#7048e8' }
    return null
  },

  statusIconOf(a) {
    if (a.kind === 'npc' && a.state === 'watch') return '📱'
    if (a.kind === 'madman' && a.variant === 'gloom') return '🌧️'
    if (a.kind === 'madman' && a.pinned) return '🔒'
    return null
  }
})
