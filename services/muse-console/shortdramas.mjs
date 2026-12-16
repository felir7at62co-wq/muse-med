/** The creator centre's four work rankings, shared by the page and read adapter. */
export const SHORTDRAMAS_BOARDS=Object.freeze([
 {id:'hongguo_hot',label:'红果热榜'},
 {id:'hongguo_rating',label:'红果评分榜'},
 {id:'hongguo_upcoming',label:'红果待播榜'},
 {id:'douyin_hot',label:'抖音热榜'},
]);

/** Only these source failures may be presented to a person or a model. */
export const SHORTDRAMAS_FAILURES=Object.freeze(['login-expired','access-denied','risk-control','rate-limited','network','site-changed',
 'incomplete','paused','budget-exhausted','not-configured']);

/** Whether a requested board is one of the source's supported work rankings. */
export const isShortdramasBoard=value=>SHORTDRAMAS_BOARDS.some(item=>item.id===value);
