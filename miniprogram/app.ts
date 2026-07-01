// app.ts
App<IAppOption>({
  globalData: {
    // 部分低版本基础库不支持 WebAudioContext，页面据此降级为静音
    supportWebAudio: typeof wx.createWebAudioContext === 'function'
  }
})
