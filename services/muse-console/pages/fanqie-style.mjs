/** Fanqie catalog, comparison and book drawer. Layout follows the console's available column, including embeds. */
export const fanqieStyle=`
#fanqie{
 --fq-paper:light-dark(#fff,#1d1d1f);--fq-alt:light-dark(#f4f4f5,#2a2a2d);--fq-low:light-dark(#fafafb,#232326);
 --fq-text:light-dark(#171719,#f6f6f7);--fq-sub:light-dark(#66666b,#b7b7bd);--fq-line:light-dark(#e5e5e7,#3c3c40);
 --fq-blue:light-dark(#354ecf,#a8b5ff);--fq-tint:light-dark(#eff2ff,#272d47);--fq-ring:light-dark(#bdc8ff,#5666a5);
 --fq-green:light-dark(#007957,#86ddc0);--fq-mint:light-dark(#e6f6ee,#173c32);--fq-gold:light-dark(#87500a,#f2c581);--fq-honey:light-dark(#fff2de,#412f1a);
 container:fq / inline-size;min-width:0;color:var(--fq-text);font-variant-numeric:tabular-nums;line-height:1.45;overflow-wrap:anywhere;
}
#fanqie [hidden]{display:none!important}
#fanqie :is(button,input,select){font:inherit;color:inherit}
#fanqie button{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:none;cursor:pointer;min-height:30px;padding:4px 9px;border:0;border-radius:8px;transition:background-color .14s,color .14s,box-shadow .14s}
#fanqie :is(button,select):disabled{opacity:.64;cursor:default}
#fanqie :is(button,select,input,a,summary):focus-visible{outline:2px solid var(--fq-blue);outline-offset:1px}
#fanqie a{text-decoration:none}
#fanqie a:hover{text-decoration:underline;text-underline-offset:3px}
#fanqie :is(b,h1,h2,h3,dt,dd){margin:0;font-weight:500}
#fanqie :is(h2,h3){font-size:14px;line-height:21px}
#fanqie .fq-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
#fanqie .fq-header{gap:10px 16px;margin-bottom:18px}
#fanqie .fq-crumb{gap:10px}
#fanqie .fq-crumb :is(a,summary){font-size:15px;color:var(--fq-sub)}
#fanqie .fq-boards{position:relative}
#fanqie .fq-boards summary{list-style:none;cursor:pointer;display:flex;align-items:center;min-height:34px;gap:7px}
#fanqie .fq-boards summary::-webkit-details-marker{display:none}
#fanqie .fq-boards summary::after{content:"";width:5px;height:5px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-2px) rotate(45deg)}
#fanqie .fq-boards[open] summary::after{transform:translateY(1px) rotate(225deg)}
#fanqie .fq-boards nav{position:absolute;z-index:6;top:100%;left:0;display:grid;min-width:148px;padding:5px;background:var(--fq-paper);border:1px solid var(--fq-line);border-radius:13px;box-shadow:0 6px 24px #0002}
#fanqie .fq-boards nav a{color:var(--fq-text);padding:9px 12px;line-height:20px;border-radius:8px}
#fanqie .fq-boards nav a:is(:hover,:focus-visible){color:var(--fq-blue);background:var(--fq-tint)}
#fanqie .fq-crumb span{color:var(--fq-sub);opacity:.6}
#fanqie h1{font-size:21px;line-height:30px}
#fanqie .fq-find{margin-left:auto}
#fanqie [data-act=filters]{display:none}
#fq-search{background:var(--fq-alt);padding:0 14px;width:211px;height:34px;margin-left:auto;border:0;border-radius:999px}
#fq-search::placeholder{color:var(--fq-sub)}
#fanqie .seg{background:var(--fq-alt);flex-wrap:nowrap;align-items:center}
#fanqie .seg :is(a,button){font-size:13px;min-height:28px;color:var(--fq-sub);padding:3px 12px;border-radius:99px;white-space:nowrap}
#fanqie .seg :is([aria-current=page],[aria-pressed=true]){background:var(--fq-paper);color:var(--fq-text);box-shadow:var(--thumb-shadow);font-weight:500;text-decoration:none}
#fanqie .fq-filters{display:grid;gap:7px;padding-bottom:12px;border-bottom:1px solid var(--fq-line)}
#fanqie .fq-filter{display:grid;grid-template-columns:30px minmax(0,1fr);gap:12px}
#fanqie .fq-filter>span{line-height:30px;color:var(--fq-sub)}
#fanqie .fq-filter .fq-bar{gap:5px}
#fanqie select{cursor:pointer;color:var(--fq-text);height:31px;background-color:var(--fq-paper);border:1px solid var(--fq-line);border-radius:8px;max-width:100%;padding:0 6px;field-sizing:content}
#fanqie [data-field],#fanqie #fq-batch{color:var(--fq-sub)}
#fanqie #fq-batch{max-width:220px;border-color:transparent;background-color:transparent}
#fanqie [data-field][aria-pressed=true]:not([data-field=sort]),#fanqie select.fq-on,#fanqie #fq-batch.fq-on{color:var(--fq-blue);background:var(--fq-tint);font-weight:500}
#fanqie .fq-slices{padding:12px 0 0;gap:4px}
#fanqie .fq-slices button{padding:5px 10px}
#fanqie .fq-order{margin:10px 0;gap:8px 12px}
#fanqie .fq-statuses{gap:3px}
#fanqie .fq-statuses b{font-size:15px;line-height:20px}
#fanqie .fq-statuses button[data-field] b:empty{display:none}
#fanqie .fq-statuses button[data-field][value=completed] b{color:var(--fq-green)}
#fanqie .fq-statuses button[data-field][value=continuation] b{color:var(--fq-gold)}
#fanqie .fq-tools{margin-left:auto;gap:12px}
#fanqie #fq-pages{gap:3px;color:var(--fq-sub)}
#fanqie #fq-count{gap:10px;padding-inline:4px}
#fanqie #fq-count:empty{display:none}
#fanqie .fq-link{color:var(--fq-blue)}
#fanqie button.fq-link{padding:3px 6px}
#fanqie .fq-tag{display:inline-flex;align-items:center;width:fit-content;max-width:100%;padding:2px 6px;min-height:20px;font-size:12px;line-height:16px;border-radius:5px;background:var(--fq-alt);color:var(--fq-sub)}
#fanqie .fq-green{color:var(--fq-green);background:var(--fq-mint)}
#fanqie .fq-gold{color:var(--fq-gold);background:var(--fq-honey)}
#fanqie .fq-blue{color:var(--fq-blue);background:var(--fq-tint)}
#fanqie .fq-small{display:block;text-wrap:pretty;color:var(--fq-sub);font-size:12px;line-height:18px}
#fanqie .fq-warning{color:var(--fq-gold)}
#fq-sheet{background:var(--fq-paper);border:1px solid var(--fq-line);border-radius:13px;overflow:clip}
#fanqie .fq-grid{
 display:grid;align-items:center;gap:12px;padding:10px 14px;
 grid-template-columns:minmax(0,1fr) clamp(65px,8cqw,98px) clamp(74px,9cqw,110px) clamp(52px,7cqw,90px) clamp(88px,10cqw,132px) clamp(72px,9cqw,106px) 94px;
}
#fanqie[data-view=reserve] .fq-grid{grid-template-columns:minmax(0,1fr) clamp(106px,12cqw,162px) 68px clamp(74px,8cqw,100px) 56px clamp(88px,9cqw,120px) 78px 94px}
#fanqie .fq-labels{font-size:12px;background:var(--fq-low);color:var(--fq-sub);padding-block:8px}
#fanqie .fq-sorted{color:var(--fq-blue)}
#fanqie .fq-sorted::after{content:' ↓'}
#fq-list>article{border-top:1px solid var(--fq-line);animation:fq-enter .18s ease-out}
#fq-list .fq-grid{transition:background-color .16s}
#fq-list .fq-opened>.fq-grid{background:var(--fq-tint)}
#fanqie .fq-book,#fanqie .fq-candidate{width:100%;min-width:0;justify-content:flex-start;gap:12px;text-align:left;padding:0}
#fanqie .fq-heading{display:flex;flex-direction:column;align-items:flex-start;gap:4px;min-width:0;text-align:left}
#fanqie .fq-heading b{text-wrap:pretty;font-size:14px;line-height:20px}
#fanqie .fq-book .fq-bar{gap:3px 6px}
#fanqie .fq-cover{
 display:flex;position:relative;isolation:isolate;overflow:hidden;align-items:center;justify-content:center;flex:none;
 width:44px;height:60px;border-radius:6px;color:var(--fq-sub);background:var(--fq-alt);font-size:12px;line-height:16px;writing-mode:vertical-rl;letter-spacing:2px;
}
#fanqie .fq-cover::after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px var(--line);pointer-events:none}
#fanqie .fq-cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:var(--fq-alt);display:block}
#fanqie .fq-mobile{display:none}
#fanqie .fq-cell{line-height:20px;min-width:0}
#fanqie .fq-cell b{font-size:15px;line-height:20px}
#fanqie .fq-zero{color:var(--fq-green);font-weight:500}
#fanqie .fq-tail{display:flex;justify-content:flex-end}
#fanqie .fq-tail button,#fanqie .fq-progress{white-space:nowrap}
#fanqie .fq-tail button{gap:4px}
#fanqie .fq-tail button[aria-expanded]::after{content:'';width:5px;height:5px;border:solid currentColor;border-width:0 1px 1px 0;transform:translateY(-1px) rotate(45deg);transition:transform .16s}
#fanqie .fq-tail button[aria-expanded=true]::after{transform:translateY(1px) rotate(225deg)}
#fanqie .fq-empty{color:var(--fq-sub);padding:46px 12px;text-align:center}
#fanqie #fq-error{padding:9px 12px;border-radius:10px;background:var(--fq-honey);color:var(--fq-gold);margin-bottom:10px}
#fanqie .fq-flash{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:var(--fq-text);color:var(--fq-paper);border-radius:10px;padding:10px 16px;z-index:8;width:max-content;max-width:min(92vw,500px)}
#fanqie .fq-panel{padding:14px;background:var(--fq-low);border-top:1px solid var(--fq-line);animation:fq-enter .18s ease-out}
#fanqie .fq-hero{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
#fanqie .fq-panel>.fq-hero{margin-bottom:14px}
#fanqie .fq-panel select{margin-bottom:10px}
#fanqie .fq-hero .fq-heading{flex:1 1 190px}
#fanqie .fq-hero .fq-cover{width:64px;height:87px}
#fanqie .fq-hero .fq-title,#fanqie .fq-hero h3{min-height:0;padding:0;font-size:16px;line-height:23px;text-align:left}
#fanqie .fq-hero a{color:inherit}
#fanqie .fq-facts{display:flex;align-items:flex-start;flex-wrap:wrap;gap:8px 12px;margin:0}
#fanqie .fq-facts>div{min-width:48px;flex:1 0 auto}
#fanqie .fq-facts dt{font-size:12px;color:var(--fq-sub);font-weight:400}
#fanqie .fq-facts dd{font-size:14px;padding-top:2px}
#fanqie .fq-hero .fq-facts{flex:1 1 390px;max-width:570px}
#fanqie .fq-split{display:grid;gap:12px;grid-template-columns:minmax(0,1fr) minmax(0,1.12fr)}
#fanqie .fq-split>section{min-width:0;background:var(--fq-paper);border:1px solid var(--fq-line);border-radius:12px;padding:10px 12px 12px}
#fanqie .fq-split>section>.fq-bar:first-child{min-height:30px}
#fanqie .fq-candidates,#fanqie .fq-editions{display:grid;gap:8px;max-height:390px;overflow:auto;scrollbar-width:thin;padding:3px;margin:5px -3px -3px}
#fanqie .fq-candidate,#fanqie .fq-edition{display:flex;align-items:flex-start;gap:12px;min-width:0;position:relative;padding:10px;border-radius:10px;box-shadow:inset 0 0 0 1px var(--fq-line);transition:background-color .16s,box-shadow .16s}
#fanqie .fq-candidate[aria-pressed=true],#fanqie .fq-edition[data-selected=true]{background:var(--fq-tint);box-shadow:inset 0 0 0 1px var(--fq-ring)}
#fanqie .fq-edition .fq-heading{flex:1 1 0}
#fanqie .fq-edition .fq-link{color:inherit}
#fanqie .fq-edition .fq-facts{width:100%;margin-top:4px}
#fanqie .fq-select{font-size:12px;background:var(--fq-alt);color:var(--fq-sub)}
#fanqie .fq-select[aria-pressed=true]{background:var(--fq-blue);color:var(--fq-paper)}
#fanqie .fq-series>.fq-bar>button{margin-left:auto}
#fanqie .fq-checked{font-size:12px;color:var(--fq-sub)}
#fanqie .fq-checked span:first-child:not(.fq-small){color:var(--fq-blue)}
#fanqie .fq-checked span.fq-warning:first-child{color:var(--fq-gold)}
#fanqie .fq-analysis{display:grid;gap:10px;margin-top:12px}
#fanqie .fq-evidence{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;margin:4px 0}
#fanqie .fq-evidence>div{display:flex;gap:12px}
#fanqie .fq-evidence dt{flex:0 0 54px;color:var(--fq-sub);font-weight:400}
#fanqie .fq-evidence dd{font-weight:400}
#fanqie .fq-pick{justify-content:flex-end;gap:12px}
#fanqie .fq-add{background:var(--fq-blue);color:var(--fq-paper);min-height:32px;padding-inline:14px;font-weight:500}
#fanqie .fq-add[aria-busy=true]::before,#fq-sheet[aria-busy=true] .fq-empty::before{content:'';display:inline-block;width:12px;height:12px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;margin-right:5px;vertical-align:-2px;animation:fq-spin .75s linear infinite}

#fq-dialog{position:fixed;inset:0 0 0 auto;width:min(536px,100%);height:100%;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;border-left:1px solid var(--fq-line);background:var(--fq-paper);color:var(--fq-text);overflow:auto;overscroll-behavior:contain}
#fq-dialog[open]{animation:fq-slide .2s cubic-bezier(.22,.7,.2,1)}
#fq-dialog::backdrop{background:rgba(0,0,0,.23)}
body:has(#fq-dialog[open]){overflow:hidden}
#fanqie .fq-drawer-head{position:sticky;top:0;z-index:2;padding:12px 20px;background:var(--fq-paper);border-bottom:1px solid var(--fq-line);gap:12px}
#fanqie .fq-drawer-head button{background:var(--fq-alt)}
#fanqie .fq-drawer-head button[data-act=close]{margin-left:auto}
#fq-detail{padding:0 20px 26px}
#fanqie .fq-about,#fanqie .fq-section{padding:16px 0;display:grid;gap:10px;min-width:0}
#fanqie .fq-section{border-top:1px solid var(--fq-line)}
#fanqie .fq-section.fq-series{gap:3px}
#fanqie .fq-about .fq-actions:has(.fq-pick:empty){display:none}
#fanqie .fq-actions{justify-content:flex-end}
#fanqie .fq-episodes{max-height:168px;overflow-y:auto;gap:8px 12px}
#fanqie .fq-refs{display:grid;gap:4px;justify-items:start}
#fanqie .fq-refs button{text-align:left;justify-content:flex-start}
#fanqie .fq-refs>div{display:grid;justify-items:start;gap:1px}
#fanqie #fq-dialog .fq-editions{max-height:none;overflow:visible;margin-inline:0;padding-inline:0}
#fanqie details.fq-section{display:block;color:var(--fq-sub)}
#fanqie details.fq-section summary{cursor:pointer;color:var(--fq-text)}
#fanqie details.fq-section p{margin:10px 0 0}
@keyframes fq-enter{from{opacity:.35;transform:translateY(-3px)}to{opacity:1;transform:translateY(0)}}
@keyframes fq-slide{from{transform:translateX(42px);opacity:.35}to{transform:translateX(0);opacity:1}}
@keyframes fq-spin{to{transform:rotate(1turn)}}
@media(hover:hover){
 #fanqie button:not(:disabled,:is([aria-pressed=true],.fq-add,.fq-book)):hover{background:var(--fq-alt);color:var(--fq-text)}
 #fanqie .fq-book:hover b,#fanqie .fq-title:hover{color:var(--fq-blue)}
 #fq-list>article:not(.fq-opened)>.fq-grid:hover{background:var(--fq-low)}
 #fanqie .fq-add:hover{filter:brightness(1.1)}
}
@container fq (max-width:940px){
 #fanqie .fq-grid{padding-inline:10px;grid-template-columns:minmax(0,1fr) 62px 67px 49px 82px 70px 88px}
 #fanqie[data-view=reserve] .fq-grid{grid-template-columns:minmax(0,1fr) 62px 67px 49px 82px 70px 88px}
 #fanqie[data-view=reserve] .fq-labels span:nth-child(2){display:none}
 #fanqie .fq-stage{grid-column:1/-1;grid-row:2;display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;padding-left:56px}
 #fanqie .fq-split .fq-edition{display:grid;grid-template-columns:44px minmax(0,1fr)}
 #fanqie .fq-split .fq-edition button{grid-column:2;justify-self:start}
 #fanqie .fq-evidence{grid-template-columns:1fr}
}
@container fq (max-width:740px){
 #fanqie .fq-grid,#fanqie[data-view=reserve] .fq-grid{grid-template-columns:minmax(0,1fr) minmax(0,.78fr) minmax(0,1.35fr) minmax(0,1fr);padding:12px;align-items:start;gap:8px 12px}
 #fanqie .fq-labels,#fanqie[data-view=reserve] .fq-labels{display:none}
 #fanqie #fq-list>article:first-child{border-top:none}
 #fanqie .fq-book{grid-column:1/4;grid-row:1}
 #fanqie .fq-tail{grid-column:4;grid-row:1;align-self:center}
 #fanqie .fq-tail button{padding-inline:3px;white-space:normal}
 #fanqie .fq-tier{grid-column:1;grid-row:2}
 #fanqie .fq-stage{grid-column:2/-1;padding:0}
 #fanqie .fq-cell{grid-row:3}
 #fanqie .fq-mobile{display:block;color:var(--fq-sub);font-size:12px;line-height:18px;margin-bottom:2px}
 #fanqie .fq-split{grid-template-columns:minmax(0,1fr)}
 #fanqie .fq-split .fq-edition{display:flex}
 #fanqie .fq-filter{gap:8px}
 #fanqie .fq-header{gap:10px 12px;margin-bottom:12px}
 #fanqie .fq-order{gap:8px}
 #fanqie .fq-slices{gap:2px}
}
@container fq (max-width:570px){
 #fanqie .fq-find{width:100%;gap:8px}
 #fq-search{width:auto;flex:1 1 0;min-width:0}
 #fanqie [data-act=filters]{display:inline-flex;background:var(--fq-alt);min-width:62px}
 #fanqie [data-act=filters]:is([aria-expanded=true],.fq-on){background:var(--fq-tint);color:var(--fq-blue)}
 #fanqie:not(:has([data-act=filters][aria-expanded=true])) .fq-filters{display:none}
 #fanqie .fq-filters{animation:fq-enter .16s ease-out}
 #fanqie .fq-slices{padding-top:2px}
 #fanqie .fq-order{margin:6px 0}
 #fanqie .fq-bar.fq-tools{gap:6px}
 #fanqie .fq-tools .seg button{padding-inline:8px;font-size:12px}
 #fanqie .fq-bar#fq-count{gap:6px}
 #fanqie .fq-bar.fq-statuses{gap:1px}
 #fanqie .fq-statuses button{font-size:12px;gap:4px}
 #fanqie .fq-statuses button b{font-size:13px}
 #fanqie .fq-grid .fq-book{gap:9px}
 #fanqie .fq-grid .fq-bar{row-gap:2px}
 #fanqie .fq-panel .fq-edition .fq-facts{column-gap:10px}
 #fanqie .fq-panel .fq-edition .fq-facts>div{min-width:38px}
 #fanqie .fq-panel .fq-edition .fq-facts dd{font-size:12px}

 #fanqie .fq-header .seg{margin-left:auto}
 #fanqie .fq-filter{grid-template-columns:1fr;gap:2px}
 #fanqie .fq-filter>span{line-height:20px;font-size:12px}
 #fanqie .fq-filter .fq-bar{gap:3px}
 #fanqie :is(.fq-filter,.fq-slices,.fq-statuses) button{padding:4px 7px}
 #fanqie .fq-crumb{gap:7px}
 #fanqie .fq-crumb :is(a,summary){font-size:13px}
 #fanqie .fq-candidate-count{display:none}
 #fanqie .fq-tail button{font-size:12px;padding-inline:1px;white-space:nowrap}
 #fanqie .fq-small .fq-progress{white-space:nowrap}
 #fanqie .fq-panel{padding:12px}
 #fanqie .fq-panel .fq-edition,#fanqie #fq-detail .fq-edition{display:grid;grid-template-columns:44px minmax(0,1fr)}
 #fanqie .fq-edition button{grid-column:2;justify-self:start}
 #fanqie .fq-hero .fq-facts>div{min-width:42px}
 #fanqie .fq-hero .fq-heading{flex:1 1 130px}
 #fanqie .fq-pick{justify-content:flex-start}
 #fanqie .fq-facts dd{font-size:13px}
 #fanqie .fq-tools{margin-left:0}
 #fanqie #fq-detail{padding-inline:14px}
 #fanqie .fq-drawer-head{padding-inline:14px}
}
@media(pointer:coarse){
 #fanqie :is(button,select,input,.seg a),#fanqie .seg button{min-height:44px}
 #fanqie #fq-search{font-size:16px}
 #fanqie .fq-episodes a{padding-block:12px}
}
@media(prefers-reduced-motion:reduce){
 #fanqie *,#fanqie ::before,#fanqie ::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}
}
`;
