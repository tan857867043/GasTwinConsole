
/* UI v2 桥接：新界面按钮复用既有功能；状态由既有元素同步，零侵入核心逻辑 */
(function(){
  const $ = id => document.getElementById(id);
  function bindClick(sel, fn){
    document.querySelectorAll(sel).forEach(b => b.addEventListener('click', fn.bind(null, b)));
  }
  function observe(srcId, dstIds, mode){
    const src = $(srcId); if(!src) return;
    const apply = () => {
      const text = src.textContent;
      dstIds.forEach(id => { const d = $(id); if(d) d.textContent = text; });
    };
    apply();
    new MutationObserver(apply).observe(src, {childList:true, characterData:true, subtree:true});
  }
  function observeClass(srcId, dstIds){
    const src = $(srcId); if(!src) return;
    const apply = () => {
      const on = src.classList.contains('on');
      dstIds.forEach(id => { const d = $(id); if(d) d.classList.toggle('on', on); });
    };
    apply();
    new MutationObserver(apply).observe(src, {attributes:true, attributeFilter:['class']});
  }

  window.addEventListener('load', function(){
    /* 顶部菜单 → 既有页签 */
    TABS_SYNC();
    function TABS_SYNC(){
      ['tabBuild','tabParam','tabList','tabOut'].forEach(id => {
        const tab = $(id); if(!tab) return;
        const btn = document.querySelector('#tbMenu button[data-go="'+id+'"]'); if(!btn) return;
        const apply = () => btn.classList.toggle('on', tab.classList.contains('on'));
        apply();
        new MutationObserver(apply).observe(tab, {attributes:true, attributeFilter:['class']});
      });
    }

    /* 顶栏按钮 → 既有按钮 */
    [['tbUndo','btnUndo'],['tbRedo','btnRedo'],['tbSave','btnSave'],['tbHelp','btnHelp'],['tbProj','btnProjMgr']]
      .forEach(pair => { const a = $(pair[0]); if(a) a.addEventListener('click', () => { const b = $(pair[1]); if(b) b.click(); }); });

    /* 视口工具栏 / 右侧视图按钮 / 视角立方体 → 既有按钮 */
    bindClick('[data-tool]', b => { const t = $(b.dataset.tool); if(t) t.click(); });
    bindClick('[data-view]', b => { const v = $(b.dataset.view); if(v) v.click(); });

    /* 工具按钮选中态：由既有工具按钮同步到视口工具栏 */
    [['m_select','vt_select'],['m_draw','vt_draw'],['m_mark','vt_mark'],['m_valve','vt_valve'],
     ['m_flange','vt_flange'],['m_device','vt_device'],['m_measure','vt_measure']]
      .forEach(pair => observeClass(pair[0], [pair[1]]));

    /* 文本同步：项目名 / 统计 / 模式 */
    observe('projChip', ['projChipTop','sbProj']);
    observe('count', ['sbStats']);

    /* 统计卡片：把 count 的一句话拆成网格 */
    const count = $('count'), box = $('rbStats');
    if(count && box){
      const render = () => {
        const t = count.textContent || '';
        const pick = (label) => { const m = t.match(new RegExp(label + '\\s*(\\d+)'));
          return m ? m[1] : '0'; };
        const len = t.match(/总长\s*([\d.]+)/);
        const cells = [
          ['管段', pick('管段'), ''], ['阀门', pick('阀门'), ''],
          ['法兰', pick('法兰'), ''], ['设备', pick('设备'), ''],
          ['模型', pick('模型'), ''], ['总长 m', len ? len[1] : '0.0', 'acc']
        ];
        box.innerHTML = cells.map(c => '<div class="cell'+(c[2]?' '+c[2]:'')+'"><b>'+c[1]+'</b><span>'+c[0]+'</span></div>').join('');
      };
      render();
      new MutationObserver(render).observe(count, {childList:true, characterData:true, subtree:true});
    }

    /* 模式文字同步 */
    const chip = $('modeChip');
    if(chip){ const m = $('sbMode'); if(m) m.textContent = chip.textContent;
      new MutationObserver(() => { m.textContent = chip.textContent; }).observe(chip, {childList:true, characterData:true, subtree:true}); }
  });
})();
