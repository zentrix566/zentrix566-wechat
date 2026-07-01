// 多米诺骨牌 · 沿路线连锁倒下（由 my-vue-project 的 DominoFall.vue 移植到 Canvas 2D）
// - 手指按住在画布画一条路线，松手沿路线等间距摆放骨牌
// - 点「推倒」从第一块开始向前扑倒，连锁波顺着曲线一节节传播

const THICK = 10 // 骨牌厚度(px)，对应俯视下倒下后的宽度
const FALL_TIME = 0.16 // 单块倒下耗时(秒)
const TRIGGER_AT = 0.42 // 倒到该进度时触发后一块
const STAND_SCALE = 0.42 // 站立时长度缩放（短墩），倒下时伸长到 1
const PALETTE = ['#2f6fed', '#d4452f', '#f2a431', '#37a86b', '#8b5cf6', '#e0699a']

// 沿折线等间距重采样，返回均匀分布的点
function resample(points, step) {
  if (points.length < 2) return []
  const result = [{ x: points[0].x, y: points[0].y }]
  let prev = result[0]
  let acc = 0

  for (let i = 1; i < points.length; i++) {
    const curr = points[i]
    let dx = curr.x - prev.x
    let dy = curr.y - prev.y
    let segLen = Math.hypot(dx, dy)

    while (acc + segLen >= step && segLen > 0) {
      const t = (step - acc) / segLen
      const nx = prev.x + dx * t
      const ny = prev.y + dy * t
      result.push({ x: nx, y: ny })
      prev = { x: nx, y: ny }
      dx = curr.x - prev.x
      dy = curr.y - prev.y
      segLen = Math.hypot(dx, dy)
      acc = 0
    }
    acc += segLen
    prev = curr
  }
  return result
}

Page({
  data: {
    spacing: 30,
    running: false,
    finished: false,
    hasRoute: false,
    soundOn: true,
    count: 0,
    fallen: 0
  },

  // —— 非响应式的运行时状态（避免频繁 setData）——
  canvas: null,
  ctx: null,
  dpr: 1,
  cssW: 0,
  cssH: 0,
  rectLeft: 0,
  rectTop: 0,
  rawPoints: [],
  dominoes: [],
  isDrawing: false,
  rafId: 0,
  lastTime: 0,
  audioCtx: null,

  onReady() {
    const query = wx.createSelectorQuery()
    query
      .select('#dominoCanvas')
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
        this.render()
      })
  },

  onUnload() {
    if (this.rafId) this.canvas && this.canvas.cancelAnimationFrame(this.rafId)
    if (this.audioCtx && typeof this.audioCtx.close === 'function') this.audioCtx.close()
    this.audioCtx = null
  },

  // —— 音效：三角波木质敲击，音高随序号轻微上行 ——
  ensureAudio() {
    if (this.audioCtx) return this.audioCtx
    if (typeof wx.createWebAudioContext !== 'function') return null
    this.audioCtx = wx.createWebAudioContext()
    return this.audioCtx
  },

  playKnock(i) {
    if (!this.data.soundOn) return
    const ctx = this.ensureAudio()
    if (!ctx) return
    const now = ctx.currentTime
    const base = 180 + (i % 12) * 14
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(base, now)
    osc.frequency.exponentialRampToValueAtTime(base * 0.6, now + 0.12)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.45, now + 0.005)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.16)
  },

  // —— 触摸：把视口坐标换算为画布坐标 ——
  pointFromTouch(e) {
    const t = e.touches[0] || e.changedTouches[0]
    return { x: t.clientX - this.rectLeft, y: t.clientY - this.rectTop }
  },

  onTouchStart(e) {
    if (this.data.running) return
    this.isDrawing = true
    this.dominoes = []
    this.rawPoints = [this.pointFromTouch(e)]
    this.setData({ finished: false, hasRoute: false, count: 0, fallen: 0 })
    this.render()
  },

  onTouchMove(e) {
    if (!this.isDrawing) return
    const p = this.pointFromTouch(e)
    const last = this.rawPoints[this.rawPoints.length - 1]
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 4) {
      this.rawPoints.push(p)
      this.render()
    }
  },

  onTouchEnd() {
    if (!this.isDrawing) return
    this.isDrawing = false
    this.buildDominoes()
    this.render()
  },

  // 由笔迹生成骨牌：等间距取点 + 计算每点前进方向
  buildDominoes() {
    const samples = resample(this.rawPoints, this.data.spacing)
    if (samples.length < 2) {
      this.dominoes = []
      this.setData({ hasRoute: false, count: 0, fallen: 0 })
      return
    }
    this.dominoes = samples.map((p, i) => {
      const ahead = samples[i + 1] || p
      const behind = samples[i - 1] || p
      const angle = (Math.atan2(ahead.y - behind.y, ahead.x - behind.x) * 180) / Math.PI
      return { x: p.x, y: p.y, angle, progress: 0, color: PALETTE[i % PALETTE.length] }
    })
    this.setData({ hasRoute: true, count: this.dominoes.length, fallen: 0 })
  },

  onSpacingChange(e) {
    if (this.data.running) return
    this.setData({ spacing: e.detail.value }, () => {
      this.buildDominoes()
      this.render()
    })
  },

  onToggleSound() {
    this.setData({ soundOn: !this.data.soundOn })
  },

  onPush() {
    if (this.data.running || !this.data.hasRoute) return
    if (this.data.finished) {
      this.dominoes.forEach((d) => (d.progress = 0))
    }
    this.dominoes[0].progress = 0.001
    this.playKnock(0)
    this.setData({ running: true, finished: false, fallen: 0 })
    this.lastTime = 0
    this.rafId = this.canvas.requestAnimationFrame((t) => this.step(t))
  },

  step(now) {
    if (!this.lastTime) this.lastTime = now
    const dt = Math.min((now - this.lastTime) / 1000, 0.05)
    this.lastTime = now
    const list = this.dominoes

    for (const d of list) {
      if (d.progress > 0 && d.progress < 1) {
        d.progress = Math.min(1, d.progress + dt / FALL_TIME)
      }
    }
    // 触发后一块
    for (let i = 0; i < list.length - 1; i++) {
      if (list[i].progress >= TRIGGER_AT && list[i + 1].progress === 0) {
        list[i + 1].progress = 0.001
        this.playKnock(i + 1)
      }
    }

    this.render()
    const fallen = list.filter((d) => d.progress >= 1).length
    this.setData({ fallen })

    const stillMoving = list.some((d) => d.progress > 0 && d.progress < 1)
    if (stillMoving) {
      this.rafId = this.canvas.requestAnimationFrame((t) => this.step(t))
    } else {
      this.setData({ running: false, finished: true })
    }
  },

  onRedraw() {
    if (this.data.running) return
    if (this.rafId) this.canvas && this.canvas.cancelAnimationFrame(this.rafId)
    this.rawPoints = []
    this.dominoes = []
    this.isDrawing = false
    this.setData({ finished: false, hasRoute: false, count: 0, fallen: 0 })
    this.render()
  },

  // —— 绘制 ——
  render() {
    const ctx = this.ctx
    if (!ctx) return
    const w = this.cssW
    const h = this.cssH

    // 背景渐变
    const bg = ctx.createLinearGradient(0, 0, 0, h)
    bg.addColorStop(0, '#fbf8f1')
    bg.addColorStop(1, '#efe7d6')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)

    // 路线引导虚线
    if (this.rawPoints.length > 1) {
      ctx.save()
      ctx.setLineDash([4, 5])
      ctx.strokeStyle = 'rgba(0,0,0,0.16)'
      ctx.lineWidth = 2
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(this.rawPoints[0].x, this.rawPoints[0].y)
      for (let i = 1; i < this.rawPoints.length; i++) {
        ctx.lineTo(this.rawPoints[i].x, this.rawPoints[i].y)
      }
      ctx.stroke()
      ctx.restore()
    }

    // 骨牌
    const spacing = this.data.spacing
    for (const d of this.dominoes) {
      const rot = ((d.angle + 90 * (1 - d.progress)) * Math.PI) / 180
      const scaleX = STAND_SCALE + (1 - STAND_SCALE) * d.progress
      ctx.save()
      ctx.translate(d.x, d.y)
      ctx.rotate(rot)
      ctx.scale(scaleX, 1)
      // 亮度随倒下略降
      ctx.globalAlpha = 1
      ctx.fillStyle = this.shade(d.color, 1 - 0.18 * d.progress)
      this.roundRect(ctx, 0, -THICK / 2, spacing, THICK, 4)
      ctx.fill()
      ctx.restore()
    }

    // 空态提示
    if (this.dominoes.length === 0 && this.rawPoints.length === 0) {
      ctx.fillStyle = '#9c8f78'
      ctx.font = '15px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('✍️ 按住手指在这里画一条路线', w / 2, h / 2)
      ctx.textAlign = 'left'
    }
  },

  // 圆角矩形路径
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

  // 按比例调整颜色明度（factor<1 变暗）
  shade(hex, factor) {
    const n = parseInt(hex.slice(1), 16)
    const r = Math.round(((n >> 16) & 255) * factor)
    const g = Math.round(((n >> 8) & 255) * factor)
    const b = Math.round((n & 255) * factor)
    return `rgb(${r},${g},${b})`
  }
})
