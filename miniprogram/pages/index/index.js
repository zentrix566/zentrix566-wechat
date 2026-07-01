// 主页：展示所有小游戏入口卡片，点击跳转对应页面
Page({
  data: {
    games: [
      {
        key: 'domino',
        emoji: '🀄',
        title: '多米诺骨牌',
        desc: '手指画一条路线，松手生成骨牌，点推倒看连锁倒下',
        url: '/pages/domino/domino'
      },
      {
        key: 'crazy',
        emoji: '🤪',
        title: '密闭空间发疯小人',
        desc: '一群疯子乱砸家具、吓跑路人，点角色 / 拖物体当上帝之手',
        url: '/pages/crazy/crazy'
      },
      {
        key: 'worldcup',
        emoji: '⚽',
        title: '世界杯 · 点球大战',
        desc: '拖拽调整角度和力度射门，10 次挑战 AI 守门员',
        url: '/pages/worldcup/worldcup'
      }
    ]
  },

  onCardTap(e) {
    const url = e.currentTarget.dataset.url
    wx.navigateTo({ url })
  }
})
