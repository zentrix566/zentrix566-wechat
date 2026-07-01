// 世界杯 · 点球大战（由 my-vue-project 的 WorldCupKick.vue 移植到小程序 Canvas 2D）
// - 拖拽球附近调整方向与力度，松手射门，10 次挑战 AI 守门员
// - 纯矢量绘制（无 emoji），性能友好

const FIELD_COLOR = '#3a7d3a'
const FIELD_STRIPE_COLOR = '#4a8d4a'
const LINE_COLOR = 'rgba(255,255,255,0.65)'
const BALL_RADIUS = 11
const GOAL_WIDTH = 320
const GOAL_HEIGHT = 52
const POST_WIDTH = 8
const KEEPER_W = 44
const KEEPER_H = 66
const MAX_SHOTS = 10
const FRICTION = 0.988
const BOUNCE_DAMPING = 0.65
const KEEPER_SPEED = 4.2
const KEEPER_REACTION = 5
const AIM_MAX_DIST = 130
const POWER_MULT = 0.19
const STOP_THRESHOLD = 0.25

Page({
  data: {
    score: 0,
    shotsTaken: 0,
    maxShots: MAX_SHOTS,
    gameState: 'idle', // idle | aiming | flying | goal | saved | miss | finished
    rate: 0
  },

  // —— 运行时状态 ——
  canvas: null,
  ctx: null,
  rafId: 0,
  rectLeft: 0,
  rectTop: 0,
  W: 0,
  H: 0,
  ball: { x: 0, y: 0, vx: 0, vy: 0, r: BALL_RADIUS },
  keeper: { x: 0, y: 0, w: KEEPER_W, h: KEEPER_H, vx: 0 },
  goal: { x: 0, y: 0, w: GOAL_WIDTH, h: GOAL_HEIGHT },
  aim: { x: 0, y: 0 },
  isAiming: false,
  reactionTimer: 0,
  resetTimer: null,
  particles: [],
  fieldCanvas: null, // 预渲染的静态球场背景（离屏）
  fieldReady: false,

  onReady() {
    const query = wx.createSelectorQuery()
    query
      .select('#kickCanvas')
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
        this.W = info.width
        this.H = info.height
        this.rectLeft = info.left
        this.rectTop = info.top

        this.resetPositions()
        // 预渲染球场静态背景到离屏画布，避免每帧重复绘制
        this.buildFieldCanvas()
        this.rafId = canvas.requestAnimationFrame(() => this.loop())
      })
  },

  onUnload() {
    if (this.rafId && this.canvas) this.canvas.cancelAnimationFrame(this.rafId)
    if (this.resetTimer) clearTimeout(this.resetTimer)
  },

  // 预渲染静态球场背景到离屏画布，之后每帧直接贴图，省去逐帧绘制草地/标线/球门
  buildFieldCanvas() {
    if (typeof wx.createOffscreenCanvas !== 'function') {
      this.fieldReady = false
      return
    }
    const dpr = wx.getSystemInfoSync().pixelRatio || 1
    const pw = Math.max(1, Math.round(this.W * dpr))
    const ph = Math.max(1, Math.round(this.H * dpr))
    try {
      const off = wx.createOffscreenCanvas({ type: '2d', width: pw, height: ph })
      const octx = off.getContext('2d')
      octx.scale(dpr, dpr)
      this.drawField(octx)
      this.drawGoal(octx)
      this.fieldCanvas = off
      this.fieldReady = true
    } catch (e) {
      console.warn('[worldcup] 离屏球场构建失败，降级为逐帧绘制', e)
      this.fieldReady = false
    }
  },

  setState(s) {
    if (this.data.gameState !== s) this.setData({ gameState: s })
  },

  resetPositions() {
    const W = this.W
    const H = this.H
    const ball = this.ball
    const goal = this.goal
    const keeper = this.keeper

    ball.x = W / 2
    ball.vx = 0
    ball.vy = 0

    goal.w = Math.min(GOAL_WIDTH, W * 0.82)
    goal.x = (W - goal.w) / 2
    goal.y = 14

    // 点球点距球门线约画布高度的 28%（近景俯视）
    ball.y = goal.y + goal.h + H * 0.28

    keeper.x = W / 2 - KEEPER_W / 2
    keeper.y = goal.y + goal.h + 18
    keeper.vx = 0

    this.reactionTimer = 0
  },

  // —— 物理 & 逻辑 ——
  update() {
    if (this.data.gameState !== 'flying') return
    const W = this.W
    const H = this.H
    const ball = this.ball
    const goal = this.goal
    const keeper = this.keeper

    ball.x += ball.vx
    ball.y += ball.vy
    ball.vx *= FRICTION
    ball.vy *= FRICTION

    // 边界反弹
    if (ball.x - ball.r < 0) {
      ball.x = ball.r
      ball.vx = Math.abs(ball.vx) * BOUNCE_DAMPING
    }
    if (ball.x + ball.r > W) {
      ball.x = W - ball.r
      ball.vx = -Math.abs(ball.vx) * BOUNCE_DAMPING
    }
    if (ball.y + ball.r > H) {
      ball.y = H - ball.r
      ball.vy = -Math.abs(ball.vy) * BOUNCE_DAMPING
    }
    // 顶部边界（球门上方）
    if (ball.y - ball.r < 0) {
      if (ball.x < goal.x || ball.x > goal.x + goal.w) {
        ball.y = ball.r
        ball.vy = Math.abs(ball.vy) * BOUNCE_DAMPING
      } else {
        this.endShot('miss')
        return
      }
    }

    // 球门柱碰撞
    const leftPost = goal.x
    const rightPost = goal.x + goal.w
    const postTop = goal.y
    const postBottom = goal.y + goal.h

    if (
      ball.x + ball.r > leftPost &&
      ball.x - ball.r < leftPost + POST_WIDTH &&
      ball.y > postTop &&
      ball.y < postBottom
    ) {
      ball.x = leftPost - ball.r
      ball.vx = -Math.abs(ball.vx) * BOUNCE_DAMPING
    }
    if (
      ball.x + ball.r > rightPost - POST_WIDTH &&
      ball.x - ball.r < rightPost &&
      ball.y > postTop &&
      ball.y < postBottom
    ) {
      ball.x = rightPost + ball.r
      ball.vx = Math.abs(ball.vx) * BOUNCE_DAMPING
    }

    // 守门员 AI
    this.reactionTimer++
    if (this.reactionTimer > KEEPER_REACTION) {
      const kc = keeper.x + keeper.w / 2
      const diff = ball.x - kc
      keeper.vx = Math.abs(diff) > 2 ? Math.sign(diff) * KEEPER_SPEED : 0
    }
    keeper.x += keeper.vx
    const minX = goal.x + POST_WIDTH
    const maxX = goal.x + goal.w - POST_WIDTH - keeper.w
    if (keeper.x < minX) keeper.x = minX
    if (keeper.x > maxX) keeper.x = maxX

    // 球 vs 守门员
    if (this.rectCircleHit(keeper, ball)) {
      this.pushBallOutOfKeeper()
      this.endShot('saved')
      return
    }

    // 进球判定
    if (
      ball.y - ball.r <= goal.y + goal.h &&
      ball.y + ball.r >= goal.y &&
      ball.x > goal.x + POST_WIDTH &&
      ball.x < goal.x + goal.w - POST_WIDTH
    ) {
      if (ball.y < keeper.y) {
        this.endShot('goal')
        return
      }
    }

    // 速度过慢 → 射偏
    const speed = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy)
    if (speed < STOP_THRESHOLD) this.endShot('miss')
  },

  rectCircleHit(rect, circle) {
    const cx = rect.x + rect.w / 2
    const cy = rect.y + rect.h / 2
    const dx = Math.abs(circle.x - cx)
    const dy = Math.abs(circle.y - cy)
    if (dx > rect.w / 2 + circle.r) return false
    if (dy > rect.h / 2 + circle.r) return false
    if (dx <= rect.w / 2) return true
    if (dy <= rect.h / 2) return true
    const cornerDx = dx - rect.w / 2
    const cornerDy = dy - rect.h / 2
    return cornerDx * cornerDx + cornerDy * cornerDy <= circle.r * circle.r
  },

  pushBallOutOfKeeper() {
    const keeper = this.keeper
    const ball = this.ball
    const cx = keeper.x + keeper.w / 2
    const cy = keeper.y + keeper.h / 2
    const dx = ball.x - cx
    const dy = ball.y - cy
    const dist = Math.sqrt(dx * dx + dy * dy) || 1
    const push = ball.r + Math.max(keeper.w, keeper.h) / 2 + 2
    ball.x = cx + (dx / dist) * push
    ball.y = cy + (dy / dist) * push
    ball.vx = (dx / dist) * 3
    ball.vy = (dy / dist) * 3
  },

  endShot(result) {
    this.setState(result)
    let score = this.data.score
    if (result === 'goal') {
      score++
      this.spawnParticles(this.ball.x, this.ball.y, '#ffd700', 25)
      this.spawnParticles(this.ball.x, this.ball.y, '#ff4444', 15)
    } else if (result === 'saved') {
      this.spawnParticles(this.ball.x, this.ball.y, '#ffff00', 15)
    }
    this.setData({ score, shotsTaken: this.data.shotsTaken + 1 })
    this.scheduleReset()
  },

  scheduleReset() {
    if (this.resetTimer) clearTimeout(this.resetTimer)
    this.resetTimer = setTimeout(() => {
      if (this.data.shotsTaken >= MAX_SHOTS) {
        this.setState('finished')
        this.setData({ rate: Math.round((this.data.score / MAX_SHOTS) * 100) })
      } else {
        this.resetShot()
      }
      this.resetTimer = null
    }, 1400)
  },

  spawnParticles(x, y, color, count = 20) {
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 7,
        vy: (Math.random() - 0.5) * 7 - 2,
        life: 1,
        color,
        size: Math.random() * 4 + 2
      })
    }
  },

  updateParticles() {
    this.particles = this.particles.filter((p) => p.life > 0)
    for (const p of this.particles) {
      p.x += p.vx
      p.y += p.vy
      p.vy += 0.12
      p.life -= 0.018
    }
  },

  // —— 渲染 ——
  drawField(customCtx) {
    const ctx = customCtx || this.ctx
    const W = this.W
    const H = this.H
    const goal = this.goal
    const stripeH = 28
    for (let y = 0; y < H; y += stripeH) {
      ctx.fillStyle = Math.floor(y / stripeH) % 2 === 0 ? FIELD_COLOR : FIELD_STRIPE_COLOR
      ctx.fillRect(0, y, W, stripeH)
    }

    ctx.strokeStyle = LINE_COLOR
    ctx.lineWidth = 2

    ctx.beginPath()
    ctx.moveTo(0, goal.y + goal.h)
    ctx.lineTo(W, goal.y + goal.h)
    ctx.stroke()

    const penW = goal.w + 180
    const penH = H * 0.48
    const penX = (W - penW) / 2
    ctx.strokeRect(penX, goal.y + goal.h, penW, penH)

    const smallPenW = goal.w + 40
    const smallPenH = H * 0.2
    const smallPenX = (W - smallPenW) / 2
    ctx.strokeRect(smallPenX, goal.y + goal.h, smallPenW, smallPenH)

    const spotY = goal.y + goal.h + H * 0.28
    ctx.beginPath()
    ctx.arc(W / 2, spotY, 5, 0, Math.PI * 2)
    ctx.fillStyle = LINE_COLOR
    ctx.fill()

    const arcR = H * 0.14
    const arcY = goal.y + goal.h + H * 0.48
    ctx.beginPath()
    ctx.arc(W / 2, arcY, arcR, -Math.PI, 0, true)
    ctx.stroke()

    const midY = H + Math.min(W, H) * 0.08
    ctx.beginPath()
    ctx.arc(W / 2, midY, Math.min(W, H) * 0.12, -Math.PI, 0, true)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(0, midY)
    ctx.lineTo(W, midY)
    ctx.stroke()
  },

  drawGoal(customCtx) {
    const ctx = customCtx || this.ctx
    const goal = this.goal
    ctx.fillStyle = '#e8e8e8'
    ctx.fillRect(goal.x, goal.y, POST_WIDTH, goal.h)
    ctx.fillRect(goal.x + goal.w - POST_WIDTH, goal.y, POST_WIDTH, goal.h)
    ctx.fillRect(goal.x, goal.y, goal.w, 4)

    ctx.save()
    ctx.beginPath()
    ctx.rect(goal.x + POST_WIDTH, goal.y + 4, goal.w - POST_WIDTH * 2, goal.h - 4)
    ctx.clip()
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'
    ctx.lineWidth = 1
    for (let x = goal.x; x <= goal.x + goal.w; x += 10) {
      ctx.beginPath()
      ctx.moveTo(x, goal.y)
      ctx.lineTo(x, goal.y + goal.h)
      ctx.stroke()
    }
    for (let y = goal.y; y <= goal.y + goal.h; y += 10) {
      ctx.beginPath()
      ctx.moveTo(goal.x, y)
      ctx.lineTo(goal.x + goal.w, y)
      ctx.stroke()
    }
    ctx.restore()
  },

  drawKeeper() {
    const ctx = this.ctx
    const keeper = this.keeper
    ctx.fillStyle = '#e63946'
    this.roundRect(ctx, keeper.x, keeper.y, keeper.w, keeper.h, 3)
    ctx.fill()

    ctx.fillStyle = '#f4a261'
    ctx.beginPath()
    ctx.arc(keeper.x + keeper.w / 2, keeper.y - 6, 8, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = '#ffe066'
    ctx.beginPath()
    ctx.arc(keeper.x - 2, keeper.y + 12, 5, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.arc(keeper.x + keeper.w + 2, keeper.y + 12, 5, 0, Math.PI * 2)
    ctx.fill()
  },

  drawBall() {
    const ctx = this.ctx
    const ball = this.ball
    // 阴影
    ctx.beginPath()
    ctx.ellipse(ball.x, ball.y + ball.r + 3, ball.r * 0.7, ball.r * 0.25, 0, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(0,0,0,0.2)'
    ctx.fill()

    // 球体
    ctx.beginPath()
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.strokeStyle = '#ccc'
    ctx.lineWidth = 1
    ctx.stroke()

    // 足球纹理
    ctx.save()
    ctx.beginPath()
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2)
    ctx.clip()
    ctx.fillStyle = '#1a1a1a'
    ctx.beginPath()
    for (let i = 0; i < 5; i++) {
      const a = (i * 2 * Math.PI) / 5 - Math.PI / 2
      const px = ball.x + Math.cos(a) * ball.r * 0.4
      const py = ball.y + Math.sin(a) * ball.r * 0.4
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.closePath()
    ctx.fill()
    for (let i = 0; i < 6; i++) {
      const a = (i * 2 * Math.PI) / 6
      ctx.beginPath()
      ctx.arc(
        ball.x + Math.cos(a) * ball.r * 0.72,
        ball.y + Math.sin(a) * ball.r * 0.72,
        ball.r * 0.22,
        0,
        Math.PI * 2
      )
      ctx.fill()
    }
    ctx.restore()
  },

  drawAimLine() {
    if (!this.isAiming || this.data.gameState !== 'aiming') return
    const ctx = this.ctx
    const ball = this.ball
    const aim = this.aim
    const dx = aim.x - ball.x
    const dy = aim.y - ball.y
    const dist = Math.sqrt(dx * dx + dy * dy)
    const power = Math.min(dist, AIM_MAX_DIST) / AIM_MAX_DIST
    const angle = Math.atan2(dy, dx)
    const lineLen = 35 + power * 90

    ctx.beginPath()
    ctx.moveTo(ball.x, ball.y)
    ctx.lineTo(ball.x + Math.cos(angle) * lineLen, ball.y + Math.sin(angle) * lineLen)
    ctx.strokeStyle = `rgba(255, 220, 50, ${0.5 + power * 0.5})`
    ctx.lineWidth = 3
    ctx.setLineDash([7, 4])
    ctx.stroke()
    ctx.setLineDash([])

    ctx.beginPath()
    ctx.arc(ball.x + Math.cos(angle) * lineLen, ball.y + Math.sin(angle) * lineLen, 5, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255, 100, 0, ${0.6 + power * 0.4})`
    ctx.fill()

    ctx.beginPath()
    ctx.arc(aim.x, aim.y, 8, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,0.4)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,255,255,0.7)'
    ctx.lineWidth = 2
    ctx.stroke()
  },

  drawParticles() {
    const ctx = this.ctx
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life)
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  },

  draw() {
    const ctx = this.ctx
    ctx.clearRect(0, 0, this.W, this.H)
    // 静态球场背景：优先贴离屏预渲染图，降级时逐帧绘制
    if (this.fieldReady) {
      ctx.drawImage(this.fieldCanvas, 0, 0, this.W, this.H)
    } else {
      this.drawField(ctx)
      this.drawGoal(ctx)
    }
    this.drawKeeper()
    this.drawAimLine()
    this.drawBall()
    this.drawParticles()
  },

  loop() {
    this.update()
    this.updateParticles()
    this.draw()
    this.rafId = this.canvas.requestAnimationFrame(() => this.loop())
  },

  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + r)
    ctx.lineTo(x + w, y + h - r)
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
    ctx.lineTo(x + r, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - r)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
  },

  // —— 输入处理 ——
  getPos(e) {
    const src = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0])
    if (!src) return { x: 0, y: 0 }
    return { x: src.clientX - this.rectLeft, y: src.clientY - this.rectTop }
  },

  onTouchStart(e) {
    const state = this.data.gameState
    if (state !== 'idle' && state !== 'aiming') return
    const pos = this.getPos(e)
    const dx = pos.x - this.ball.x
    const dy = pos.y - this.ball.y
    if (Math.sqrt(dx * dx + dy * dy) <= this.ball.r * 3.5) {
      this.isAiming = true
      this.setState('aiming')
      this.aim.x = pos.x
      this.aim.y = pos.y
    }
  },

  onTouchMove(e) {
    if (!this.isAiming) return
    const pos = this.getPos(e)
    this.aim.x = pos.x
    this.aim.y = pos.y
  },

  onTouchEnd() {
    if (!this.isAiming) return
    this.isAiming = false
    const dx = this.aim.x - this.ball.x
    const dy = this.aim.y - this.ball.y
    const dist = Math.sqrt(dx * dx + dy * dy)
    if (dist > 8) {
      const power = Math.min(dist, AIM_MAX_DIST) / AIM_MAX_DIST
      const angle = Math.atan2(dy, dx)
      this.ball.vx = Math.cos(angle) * power * AIM_MAX_DIST * POWER_MULT
      this.ball.vy = Math.sin(angle) * power * AIM_MAX_DIST * POWER_MULT
      this.setState('flying')
      this.reactionTimer = 0
    } else {
      this.setState('idle')
    }
  },

  onResetShot() {
    if (this.data.gameState === 'flying' || this.data.gameState === 'finished') return
    this.resetShot()
  },

  resetShot() {
    if (this.resetTimer) {
      clearTimeout(this.resetTimer)
      this.resetTimer = null
    }
    this.setState('idle')
    this.resetPositions()
  },

  onResetGame() {
    if (this.resetTimer) {
      clearTimeout(this.resetTimer)
      this.resetTimer = null
    }
    this.particles = []
    this.setData({ score: 0, shotsTaken: 0, rate: 0 })
    this.setState('idle')
    this.resetPositions()
  }
})
