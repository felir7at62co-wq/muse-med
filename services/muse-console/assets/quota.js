// Present the server-rendered quota dialogs as modal and populate the editable amount from a quick choice.
const active=document.querySelector('.nav a[aria-current="page"]');
if(matchMedia('(max-width:760px)').matches)active?.scrollIntoView({block:'nearest',inline:'nearest'});

const filters=document.querySelector('.quota-filters');
filters?.elements.dept.addEventListener('change',()=>{filters.elements.group.value='';});

const dialog=document.querySelector('[data-quota-dialog]');
if(dialog){
 dialog.removeAttribute('open');
 dialog.showModal();
 dialog.addEventListener('cancel',event=>{event.preventDefault();location.assign(dialog.dataset.back);});
 dialog.addEventListener('click',event=>{
  if(event.target!==dialog)return;
  const box=dialog.getBoundingClientRect();
  if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)location.assign(dialog.dataset.back);
 });
 const input=dialog.querySelector('#quota-amount');
 if(input){
  const buttons=dialog.querySelectorAll('[data-quota-amount]');
  const update=()=>{for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.quotaAmount===input.value));};
  for(const button of buttons)button.addEventListener('click',()=>{input.value=button.dataset.quotaAmount;update();});
  input.addEventListener('input',update);
  update();
 }
}
else if(location.hash.startsWith('#quota-person-'))document.getElementById(location.hash.slice(1))?.querySelector('a')?.focus({preventScroll:true});
