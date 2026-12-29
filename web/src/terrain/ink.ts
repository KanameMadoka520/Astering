// Materials are specified as final display colours. No tone mapping or post-processing passes.
export const vertex = /* glsl */ `
 attribute float ink;
 attribute vec3 ridge;
 varying vec3 normal3;
 varying float shade;
 varying vec3 world;
 void main(){
  world=position;
  normal3=ridge;
  shade=ink;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }
`
export const fragment = /* glsl */ `
 varying vec3 world;
 varying vec3 normal3;
 varying float shade;
 uniform vec3 tone;
 uniform vec3 low;
 uniform vec3 light;
 uniform vec3 umbra;
 uniform float printStyle;
 uniform sampler2D hills;
 uniform vec3 anchor;
 uniform float size;
 uniform vec2 resolution;
 float rule(float x,float width){
  float stepPx=max(.00001,fwidth(x));
  return (1.-smoothstep(.0,width,abs(fract(x+.5)-.5)/stepPx))*(1.-smoothstep(.26,.65,stepPx));
 }
 float grain(vec2 co) {
  vec3 p=fract(vec3(co.xyx)*vec3(.113,.173,.109));
  p+=dot(p,p.zyx+33.33);
  return fract((p.x+p.y)*p.z);
 }
 float testShade(vec2 p){
  return smoothstep(.005,.032,texture2D(hills,p).r*.671-world.y);
 }
 void main(){
  vec3 p=world;
  vec3 n=normalize(cross(dFdx(world),dFdy(world)));
  if(shade<1.)n=normalize(mix(n,normal3,.78));
  vec3 sun=normalize(light);
  vec2 s=(p.xz-light.xz/light.y*p.y)/3.+.5;
  vec2 texel=vec2(.63,-.63)/size;
  float shadow=.25*(testShade(s+texel.xx)+testShade(s+texel.xy)+testShade(s+texel.yx)+testShade(s+texel.yy));
  float lit=dot(n,sun);
  vec2 q=gl_FragCoord.xy/resolution;
  float speckle=grain(gl_FragCoord.xy);
  vec3 col;
  if(shade<1.) {
   float steep=1.-abs(n.y);
   float fall=smoothstep(.35,1.08,-p.z);
   float elevation=p.y*48.;
   float contour=.095;
   float gridScale=5.;
   float gridInk=.06;
   if(printStyle<.5) {
    float incline=.931+.168*(lit-.56)-.038*steep+.022*p.y;
    col=mix(vec3(.437,.487,.542),tone,clamp((incline-.53)*2.21,0.,1.));
    col+=vec3(.03,.022,.018)*smoothstep(.21,.41,p.y);
    float shore=1.-smoothstep(.0001,.008,p.y);
    float ripples=p.z*75.+.16*sin(p.x*25.+p.z*8.);
    vec3 tide=low-vec3(.055,.032,.011)*rule(ripples,.51)+vec3(.043)*sin(ripples*.24);
    col=mix(col,tide+.028*speckle,shore);
   } else if(printStyle<1.5) {
    float snow=clamp(.65+.37*lit+.36*p.y-.14*steep,0.,1.);
    col=mix(low,tone,snow);
    elevation=p.y*58.;
    contour=.079;
    gridScale=4.;
    gridInk=.045;
   } else {
    float slope=clamp(.67+.34*lit+.13*p.y-.06*steep,0.,1.);
    col=mix(low,tone,slope);
    float sand=p.z*.77-p.x*.62;
    col-=vec3(.063,.043,.021)*rule(sand*23.+elevation*.3,.7);
    elevation=p.y*30.;
    contour=.069;
    gridScale=3.5;
    gridInk=.04;
   }
   col+=(speckle-.5)*(.027+steep*.035);
   float line=max(.68*rule(elevation,.62),rule(elevation/4.,1.05));
   col-=vec3(contour)*line*(1.-.75*steep);
   float grid=max(rule(p.x*gridScale,.66),rule(p.z*gridScale,.66));
   col-=vec3(gridInk)*grid;
   vec2 tick=abs(fract(p.xz*gridScale+.5)-.5);
   float crossline=min(tick.x,tick.y);
   float notches=1.-smoothstep(.0,.009,crossline);
   col-=vec3(.36,.35,.34)*notches*(1.-smoothstep(.02,.055,max(tick.x,tick.y)));
   float circle=distance(p.xz,anchor.xz);
   float inner=abs(circle-.141);
   float stroke=1.-smoothstep(.0001,max(.0002,1.34*fwidth(inner)),inner);
   col=mix(col,vec3(.055,.061,.084),stroke*.78);
   col=mix(col,vec3(.99,.961,.036),.29*smoothstep(.145,.147,circle)*(1.-smoothstep(.163,.165,circle))*rule((p.x+p.z)*53.,1.33));
   col=mix(col,tone,.22*fall);
  } else {
   float k=.5+.5*lit;
   col=mix(vec3(.175,.224,.247),vec3(.72,.76,.81),k);
   if(shade>2.5)col=vec3(.037,.045,.054)+.105*k;
   if(shade>3.5)col=vec3(1.,.945,.013)*(.9+.12*k);
   if(shade>4.5)col=mix(vec3(.46,.51,.56),vec3(1.,1.,.994),k);
   if(shade>5.5)col=vec3(.137,.173,.211)+.108*k;
  }
  col*=1.-shadow*umbra;
  float boundary=max(abs(p.x)*.821,abs(p.z)*1.10);
  float opacity=1.-smoothstep(.70,1.035,boundary);
  float paper=grain(floor(gl_FragCoord.xy/3.));
  opacity=mix(opacity,smoothstep(paper-.07,paper+.07,opacity),.36);
  opacity*=smoothstep(.0,.057,q.x)*(1.-smoothstep(.943,1.,q.x));
  opacity*=.41+.59*smoothstep(.0,.086,min(q.y,1.-q.y));
  gl_FragColor=vec4(clamp(col,0.,1.),opacity);
 }
`
