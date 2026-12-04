// Tool-schema rewrites a supplier requires, applied to a parsed Chat Completions body just before it is forwarded.
// Gemini accepts only string `enum` values in function parameter schemas; a number, boolean or null anywhere fails the
// whole request with HTTP 400 "Invalid value at 'tools[0].function_declarations[N]…enum[0]' (TYPE_STRING)".
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const schemaMaps=['properties','patternProperties','$defs','definitions','dependentSchemas'];
const schemaLists=['anyOf','oneOf','allOf','prefixItems'];
const schemaValues=['items','additionalItems','additionalProperties','unevaluatedItems','unevaluatedProperties','contains','propertyNames','not','if','then','else'];

/** Whether an upstream model id names a Gemini model, whose tool parameter schemas accept only string `enum` values.
 * @param {unknown} model Upstream model id, optionally behind a vendor path such as `google/`.
 * @returns {boolean} The last `/` segment starts with `gemini-`, ignoring case.
 */
export function stringEnumsOnly(model){return typeof model==='string'&&/^gemini-/i.test(model.split('/').at(-1));}

// Copy-on-write walk over JSON Schema keywords only, so data under `default`, `examples` or `const` is never touched.
function rewrite(node){
 if(!plain(node))return node;
 let copy;const set=(key,value)=>{if(value!==node[key])(copy??={...node})[key]=value;};
 for(const key of schemaMaps)if(plain(node[key])){
  let map;for(const [name,child] of Object.entries(node[key])){const next=rewrite(child);if(next!==child)(map??={...node[key]})[name]=next;}
  if(map)set(key,map);
 }
 const list=value=>{const next=value.map(rewrite);return next.some((child,index)=>child!==value[index])?next:value;};
 for(const key of schemaLists)if(Array.isArray(node[key]))set(key,list(node[key]));
 for(const key of schemaValues)if(Array.isArray(node[key]))set(key,list(node[key]));else if(plain(node[key]))set(key,rewrite(node[key]));
 if(Array.isArray(node.enum)&&node.enum.some(value=>typeof value!=='string')){
  copy??={...node};delete copy.enum;
  const allowed='Allowed values: '+JSON.stringify(node.enum)+'.';
  copy.description=typeof node.description==='string'&&node.description.trim()?node.description.trimEnd()+' '+allowed:allowed;
 }
 return copy??node;
}

/** The body to send to `body.model`. For a Gemini model, every tool parameter schema whose `enum` holds a non-string
 * value loses that `enum` and gains `Allowed values: <JSON array>.` at the end of its description; the tool still
 * checks the arguments it receives. Any other body, and a Gemini body with nothing to rewrite, is returned as the same
 * object, so its serialized bytes do not change. The input body is never modified.
 * @param {object} body Parsed Chat Completions request whose `model` is the upstream model id.
 * @returns {object} The body to serialize and forward.
 */
export function forwardedToolSchemas(body){
 if(!stringEnumsOnly(body.model)||!Array.isArray(body.tools))return body;
 let tools;
 body.tools.forEach((tool,index)=>{
  const parameters=tool?.function?.parameters,next=rewrite(parameters);
  if(next!==parameters)(tools??=[...body.tools])[index]={...tool,function:{...tool.function,parameters:next}};
 });
 return tools?{...body,tools}:body;
}
