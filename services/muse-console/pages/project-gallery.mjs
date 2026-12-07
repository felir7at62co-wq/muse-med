/** A project gallery dialog. Its image, caption and original link follow the selected gallery link. */
export const PROJECT_GALLERY_PREVIEW=`<style>
html:has(.project-gallery[open]){overflow:hidden;scrollbar-gutter:stable}
[data-gallery-image]{cursor:zoom-in}
.project-gallery{width:min(920px,calc(100% - 24px));max-height:calc(100dvh - 24px);padding:14px;border:1px solid var(--rim);border-radius:16px;background:var(--card);color:var(--ink)}
.project-gallery[open]{display:grid;gap:12px}
.project-gallery::backdrop{background:rgba(0,0,0,.65)}
.project-gallery-head,.project-gallery-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.project-gallery-head h2{margin:0;flex:1;min-width:120px;font-size:14px;overflow-wrap:anywhere}
.project-gallery img{display:block;width:100%;height:min(68vh,calc(100dvh - 170px));object-fit:contain;border-radius:10px;background:var(--hover)}
.project-gallery img[hidden]{display:none}
.project-gallery-actions output{color:var(--ink2);font-variant-numeric:tabular-nums}
.project-gallery .btn:disabled{opacity:.5;cursor:default}
</style>
<dialog class="project-gallery" data-project-gallery aria-labelledby="project-gallery-title">
 <div class="project-gallery-head"><h2 id="project-gallery-title">图片预览</h2><button type="button" class="btn" data-gallery-close autofocus>关闭</button></div>
 <img alt="" referrerpolicy="no-referrer">
 <p class="note" data-gallery-error hidden>图片暂时无法显示。</p>
 <div class="project-gallery-actions"><button type="button" class="btn" data-gallery-prev>上一张</button><output data-gallery-position></output><button type="button" class="btn" data-gallery-next>下一张</button><a class="t" data-gallery-original target="_blank" rel="noopener noreferrer">打开原图</a></div>
</dialog>`;
