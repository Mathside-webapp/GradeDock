(function () {
  const Scanner = {
    stream: null,
    facingMode: 'environment',

    async startCamera(video) {
      this.stopCamera(video);
      if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        throw new Error('Camera needs HTTPS. Open GradeDock using your GitHub Pages link, or use Take photo instead.');
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera not supported here. Use Take photo instead or Upload image.');
      }
      const preferred = {audio:false, video:{
        facingMode:{ideal:this.facingMode},
        width:{ideal:1920},
        height:{ideal:1440},
        frameRate:{ideal:24,max:30}
      }};
      try {
        try { this.stream = await navigator.mediaDevices.getUserMedia(preferred); }
        catch (err) {
          if (['OverconstrainedError','NotFoundError','TypeError'].includes(err?.name)) {
            this.stream = await navigator.mediaDevices.getUserMedia({video:true,audio:false});
          } else { throw err; }
        }
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('playsinline','');
        video.srcObject = this.stream;
        try {
          const track=this.stream.getVideoTracks()[0];
          const caps=track?.getCapabilities?.() || {};
          const advanced={};
          for (const [name,value] of Object.entries({focusMode:'continuous',exposureMode:'continuous',whiteBalanceMode:'continuous'})) {
            if (Array.isArray(caps[name]) && caps[name].includes(value)) advanced[name]=value;
          }
          if (Object.keys(advanced).length) await track.applyConstraints({advanced:[advanced]});
        } catch (_) { /* Optional controls are not supported on all phones. */ }

        // 'loadedmetadata' can fire while videoWidth is still zero on iOS.
        // Wait for a real frame rather than displaying a black rectangle as ready.
        const ready = new Promise((resolve,reject) => {
          let complete=false;
          const finish=(error) => {
            if(complete)return; complete=true;
            clearTimeout(timer);
            video.removeEventListener('loadeddata',check);
            video.removeEventListener('playing',check);
            video.removeEventListener('error',failed);
            error ? reject(error) : resolve();
          };
          const check=()=>{if(video.videoWidth>0 && video.videoHeight>0 && video.readyState>=2)finish();};
          const failed=()=>finish(new Error('The camera preview failed to start. Try Restart camera or Take photo instead.'));
          const timer=setTimeout(()=>finish(new Error('The camera did not provide a picture. Check camera permissions or use Take photo instead.')),8000);
          video.addEventListener('loadeddata',check);
          video.addEventListener('playing',check);
          video.addEventListener('error',failed);
          check();
        });
        await Promise.all([video.play(),ready]);
        return true;
      } catch(err) {
        this.stopCamera(video);
        if (['NotAllowedError','SecurityError','PermissionDeniedError'].includes(err?.name))
          throw new Error('Camera permission denied. Allow camera access in site settings, or tap Take photo instead.');
        if (['NotReadableError','TrackStartError','AbortError'].includes(err?.name))
          throw new Error('The camera may be in use by another app. Close it and retry, or tap Take photo instead.');
        throw err;
      }
    },

    stopCamera(video) {
      if (this.stream) this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
      if (video) video.srcObject = null;
    },

    async switchCamera(video) {
      this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
      return this.startCamera(video);
    },

    inspectFrame(video) {
      const vw = Number(video?.videoWidth || 0), vh = Number(video?.videoHeight || 0);
      if (!vw || !vh) {
        return { state: 'starting', ready: false, title: 'Camera is focusing…', text: 'Hold the phone steady and keep the paper in view.' };
      }

      // Live quality check: low-resolution enough to stay smooth on phones, but
      // large enough to see the printed registration markers and paper detail.
      const maxW = 800;
      const scale = Math.min(1, maxW / Math.max(vw,vh));
      const w = Math.max(1, Math.round(vw * scale));
      const h = Math.max(1, Math.round(vh * scale));
      if (!this._assistCanvas) this._assistCanvas = document.createElement('canvas');
      const canvas = this._assistCanvas;
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const grayAt = (x, y) => {
        const i = (y * w + x) * 4;
        return data[i] * .299 + data[i + 1] * .587 + data[i + 2] * .114;
      };

      let sum = 0, samples = 0, edge = 0, veryBright = 0, veryDark = 0;
      const step = 5;
      for (let y = step; y < h - step; y += step) {
        for (let x = step; x < w - step; x += step) {
          const g = grayAt(x, y);
          sum += g; samples++;
          if (g > 250) veryBright++;
          if (g < 28) veryDark++;
          edge += Math.abs(g - grayAt(x + step, y)) + Math.abs(g - grayAt(x, y + step));
        }
      }
      const mean = samples ? sum / samples : 0;
      const sharpness = samples ? edge / (samples * 2) : 0;
      const glare = samples ? veryBright / samples : 0;
      const darkRatio = samples ? veryDark / samples : 0;

      // Prefer page registration over whole-frame brightness: a dark desk
      // or white background does not describe the answer sheet itself.
      let markers=null;
      try { markers=this.findMarkers(canvas,800); } catch (_) {}
      if (markers) {
        const area=this.markerArea(markers)/(w*h);
        if(area>=.065) return {
          state:'ready',ready:true,title:'Four corners detected',
          text:'Hold steady and tap Capture & check.',mean,sharpness,glare,
          outline:markers.map(p=>({x:p.x/w,y:p.y/h}))
        };
      }
      if (mean < 34) {
        return { state: 'warn', ready: false, title: 'Too dark to scan', text: 'Add soft light or move out of the shadow.', mean, sharpness };
      }
      if (glare > .78 && mean > 238 && sharpness < 2.2) {
        return { state: 'warn', ready: false, title: 'Glare detected', text: 'Tilt the phone or move away from direct light.', mean, sharpness, glare };
      }
      if (sharpness < 1.15) {
        return { state: 'focus', ready: false, title: 'Image is not focused', text: 'Hold still and wait for the camera to focus.', mean, sharpness };
      }
      if (darkRatio > .78) {
        return { state: 'warn', ready: false, title: 'Paper is partly covered', text: 'Keep fingers and dark objects away from the answer sheet.', mean, sharpness };
      }

      // Check actual printed registration corners at a bounded resolution.
      // The UI calls this only periodically, not at the video frame rate.
      if(!markers) return {state:'searching',ready:false,title:'Looking for four corner marks',text:'Keep all four black squares visible. You can still capture the photo.',mean,sharpness};
      const area=this.markerArea(markers)/(w*h);
      if(area<.065)return {state:'searching',ready:false,title:'Move closer to the answer sheet',text:'Keep every black corner square inside the camera view.',mean,sharpness};
      return {
        state: 'ready', ready: true,
        title: 'Four corners detected',
        text: 'Hold steady and tap Capture & check.',
        mean, sharpness, glare, outline:markers.map(p=>({x:p.x/w,y:p.y/h}))
      };
    },

    capture(video, canvas) {
      const w = video.videoWidth, h = video.videoHeight;
      if (!w || !h) throw new Error('Camera is not ready yet.');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(video, 0, 0, w, h);
      return canvas;
    },

    markerArea(m) {
      if(!m||m.length!==4)return 0;
      const p=[m[0],m[1],m[3],m[2]];
      return Math.abs(p.reduce((s,a,i)=>{const b=p[(i+1)%4];return s+a.x*b.y-a.y*b.x;},0))/2;
    },

    frameQuality(frame, markers) {
      const scale=Math.min(1,720/Math.max(frame.width,frame.height));
      const t=document.createElement('canvas');
      t.width=Math.max(1,Math.round(frame.width*scale));t.height=Math.max(1,Math.round(frame.height*scale));
      const c=t.getContext('2d',{willReadFrequently:true});c.drawImage(frame,0,0,t.width,t.height);
      const d=c.getImageData(0,0,t.width,t.height).data,w=t.width,h=t.height;
      const gray=(x,y)=>{const i=(y*w+x)*4;return .299*d[i]+.587*d[i+1]+.114*d[i+2];};
      const m=markers||[{x:frame.width*.12,y:frame.height*.12},{x:frame.width*.88,y:frame.height*.88}];
      const x0=Math.max(2,Math.floor(Math.min(...m.map(p=>p.x))*scale)),x1=Math.min(w-2,Math.ceil(Math.max(...m.map(p=>p.x))*scale));
      const y0=Math.max(2,Math.floor(Math.min(...m.map(p=>p.y))*scale)),y1=Math.min(h-2,Math.ceil(Math.max(...m.map(p=>p.y))*scale));
      let sum=0,n=0,contrast=0;
      for(let y=y0;y<y1;y+=2)for(let x=x0;x<x1;x+=2){
        const g=gray(x,y),e=Math.abs(gray(x+1,y)-gray(x-1,y))+Math.abs(gray(x,y+1)-gray(x,y-1));
        sum+=e;contrast+=Math.min(100,e)**2;n++;
      }
      const sharp=n?(sum/n+Math.sqrt(contrast/n))*.5:0;
      const area=this.markerArea(markers)/(frame.width*frame.height);
      return sharp+Math.min(12,area*12)+Math.min(3,Math.max(0,Math.log2(Math.max(frame.width,frame.height)/720)));
    },

    async captureBestFrame(video, canvas) {
      const candidates=[];
      const add=(frame,highQuality=false)=>{
        let markers=null;
        try{markers=this.findMarkers(frame,960);}catch(_){}
        candidates.push({frame,highQuality,markers,score:this.frameQuality(frame,markers)});
      };
      // Short burst: no need for the teacher to time the exact sharp frame.
      for(let i=0;i<4;i++){
        if(i)await new Promise(r=>setTimeout(r,110));
        const frame=document.createElement('canvas');
        try{this.capture(video,frame);add(frame);}catch(_){}
      }
      const track=this.stream?.getVideoTracks?.()[0];
      if(track&&typeof window.ImageCapture==='function'){
        try{
          const capture=new window.ImageCapture(track);
          if(typeof capture.takePhoto==='function'){
            const blob=await Promise.race([capture.takePhoto(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Still photo timeout')),1500))]);
            const bitmap=await createImageBitmap(blob,{imageOrientation:'from-image'}).catch(()=>createImageBitmap(blob));
            try{
              const frame=document.createElement('canvas'),scale=Math.min(1,2800/Math.max(bitmap.width,bitmap.height));
              frame.width=Math.max(1,Math.round(bitmap.width*scale));frame.height=Math.max(1,Math.round(bitmap.height*scale));
              frame.getContext('2d').drawImage(bitmap,0,0,frame.width,frame.height);add(frame,true);
            }finally{bitmap.close?.();}
          }
        }catch(_){}
      }
      if(!candidates.length)throw new Error('Camera is not ready yet. Restart the camera or take a photo instead.');
      // Prefer a complete, registered page over a sharper image missing corners.
      candidates.sort((a,b)=>Number(!!b.markers)-Number(!!a.markers)||b.score-a.score);
      if(!candidates[0].markers){
        // Try detailed registration on the two best frames before giving up.
        for(const c of candidates.slice(0,2)){
          try{c.markers=this.findMarkers(c.frame,1600);c.score=this.frameQuality(c.frame,c.markers);}catch(_){}
        }
        candidates.sort((a,b)=>Number(!!b.markers)-Number(!!a.markers)||b.score-a.score);
      }
      const best=candidates[0];
      canvas.width=best.frame.width;canvas.height=best.frame.height;
      canvas.getContext('2d').drawImage(best.frame,0,0);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.98));
      return {canvas,blob,highQuality:best.highQuality};
    },

    async fileToCanvas(file, canvas) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      try {
        await new Promise((resolve,reject) => { img.onload=resolve; img.onerror=()=>reject(new Error('Could not read this image. Use a JPG or PNG photo.')); img.src=url; });
        const max=2800,scale=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));
        canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
        canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
        canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
        return canvas;
      } finally {URL.revokeObjectURL(url);}
    },

    // GradeDock uses four printed registration squares, not just page edges.
    // Adaptive local contrast handles shadows and nonwhite desks without OpenCV/WASM.
    // Analyse a bounded copy so live mobile scanning stays responsive.
    findMarkers(canvas, maxSize = 960) {
      const scale=Math.min(1,maxSize/Math.max(canvas.width,canvas.height));
      const w=Math.max(1,Math.round(canvas.width*scale));
      const h=Math.max(1,Math.round(canvas.height*scale));
      const temp=document.createElement('canvas');temp.width=w;temp.height=h;
      const ctx=temp.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(canvas,0,0,w,h);
      const rgba=ctx.getImageData(0,0,w,h).data;
      const gray=new Uint8Array(w*h);
      for(let i=0;i<gray.length;i++)gray[i]=Math.round(rgba[i*4]*.299+rgba[i*4+1]*.587+rgba[i*4+2]*.114);
      const integral=new Float64Array((w+1)*(h+1)),stride=w+1;
      for(let y=0;y<h;y++){
        let row=0,cur=(y+1)*stride,prev=y*stride;
        for(let x=0;x<w;x++){row+=gray[y*w+x];integral[cur+x+1]=integral[prev+x+1]+row;}
      }
      const radius=Math.max(15,Math.round(Math.min(w,h)*.034));
      const mask=new Uint8Array(w*h),stack=new Int32Array(w*h);
      const candidates=[];
      const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
      const add=(c)=>{
        const old=candidates.find(o=>dist(o,c)<Math.max(5,Math.min(o.side,c.side)*.85));
        if(old){if(c.fill>old.fill || c.area>old.area*1.2)Object.assign(old,c);}
        else candidates.push(c);
      };
      // Pass 1 is adaptive; passes 2 and 3 cover photos whose contrast is
      // already flat/strong (for example a scanned PNG or heavily exposed sheet).
      for (const mode of ['adaptive','dark','medium','adaptive-soft']) {
        if(mode==='adaptive'||mode==='adaptive-soft') {
          for(let y=0;y<h;y++){
            const top=Math.max(0,y-radius),bottom=Math.min(h-1,y+radius);
            const base=y*w,ra=top*stride,rb=(bottom+1)*stride;
            for(let x=0;x<w;x++){
              const l=Math.max(0,x-radius),r=Math.min(w-1,x+radius);
              const avg=(integral[rb+r+1]-integral[ra+r+1]-integral[rb+l]+integral[ra+l])/((r-l+1)*(bottom-top+1));
              mask[base+x]=gray[base+x]<Math.min(mode==='adaptive-soft'?232:205,avg-(mode==='adaptive-soft'?14:27))?1:0;
            }
          }
        } else {
          const threshold=mode==='dark'?110:172;
          for(let i=0;i<gray.length;i++)mask[i]=gray[i]<threshold?1:0;
        }
        for(let seed=0;seed<mask.length;seed++){
          if(!mask[seed])continue;
          let length=1,area=0,minX=w,maxX=-1,minY=h,maxY=-1;
          stack[0]=seed;mask[seed]=0;
          while(length){
            const i=stack[--length],x=i%w,y=(i/w)|0;
            area++;
            if(x<minX)minX=x;if(x>maxX)maxX=x;
            if(y<minY)minY=y;if(y>maxY)maxY=y;
            const a=x?i-1:-1,b=x<w-1?i+1:-1,c=y?i-w:-1,d=y<h-1?i+w:-1;
            if(a>=0&&mask[a]){mask[a]=0;stack[length++]=a;}
            if(b>=0&&mask[b]){mask[b]=0;stack[length++]=b;}
            if(c>=0&&mask[c]){mask[c]=0;stack[length++]=c;}
            if(d>=0&&mask[d]){mask[d]=0;stack[length++]=d;}
          }
          const bw=maxX-minX+1,bh=maxY-minY+1;
          const fill=area/(bw*bh),ratio=bw/bh;
          const soft=mode==='adaptive-soft';
          if(area<(soft?7:12)||Math.min(bw,bh)<3||Math.max(bw,bh)>Math.min(w,h)*.115||
             ratio<.42||ratio>2.38||fill<(soft?.46:.54)||area>Math.min(w,h)**2*.014)continue;
          add({x:(minX+maxX)/2,y:(minY+maxY)/2,side:Math.sqrt(area),fill,area});
        }
        if(candidates.length>=4) {
          // Not every set of four candidates is a sheet; validate the geometry.
          const best=this._chooseMarkerQuad(candidates,w,h);
          if(best)return best.map((p,i)=>({x:p.x/scale,y:p.y/scale,name:['tl','tr','bl','br'][i]}));
        }
      }
      // Make one higher-resolution attempt only when automatic registration fails.
      if (maxSize === 960 && Math.max(canvas.width,canvas.height) > 1100) return this.findMarkers(canvas, 1600);
      throw new Error('Could not align this photo automatically. Keep the whole answer sheet in view, add soft lighting, and try Capture & check again or Take photo instead.');
    },

    _chooseMarkerQuad(candidates,w,h) {
      const pool=[...candidates].sort((a,b)=>b.area-a.area).slice(0,28);
      const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
      let best=null;
      for(let a=0;a<pool.length-3;a++)for(let b=a+1;b<pool.length-2;b++)
      for(let c=b+1;c<pool.length-1;c++)for(let d=c+1;d<pool.length;d++){
        const points=[pool[a],pool[b],pool[c],pool[d]];
        const center={x:points.reduce((t,p)=>t+p.x,0)/4,y:points.reduce((t,p)=>t+p.y,0)/4};
        points.sort((p,q)=>Math.atan2(p.y-center.y,p.x-center.x)-Math.atan2(q.y-center.y,q.x-center.x));
        const sides=points.map((p,i)=>distance(p,points[(i+1)%4]));
        const short=Math.min(...sides),long=Math.max(...sides);
        if(short<Math.min(w,h)*.17||long/short>3.0||
          sides[0]/sides[2]<.43||sides[0]/sides[2]>2.3||
          sides[1]/sides[3]<.43||sides[1]/sides[3]>2.3)continue;
        const sizes=points.map(p=>p.side),meanSize=sizes.reduce((t,n)=>t+n,0)/4;
        if(Math.max(...sizes)/Math.min(...sizes)>2.6||meanSize/short<.012||meanSize/short>.11)continue;
        let area=0,convex=true;
        for(let i=0;i<4;i++){
          const p=points[i],q=points[(i+1)%4],r=points[(i+2)%4];
          area+=p.x*q.y-p.y*q.x;
          if((q.x-p.x)*(r.y-q.y)-(q.y-p.y)*(r.x-q.x)<=0)convex=false;
        }
        area=Math.abs(area)/2;
        if(!convex||area<w*h*.055)continue;
        const relative=meanSize/short;
        const fit=Math.abs(relative-30/896);
        const fill=points.reduce((t,p)=>t+p.fill,0)/4;
        const score=area*(1-Math.min(.6,fit*9))*(.7+.3*fill);
        if(!best||score>best.score)best={points:[...points],score};
      }
      if(!best)return null;
      const points=best.points;
      const first=points.reduce((b,p,i)=>p.x+p.y<points[b].x+points[b].y?i:b,0);
      const cycle=Array.from({length:4},(_,i)=>points[(first+i)%4]);
      return [cycle[0],cycle[1],cycle[3],cycle[2]];
    },

    solveHomography(dstPts, srcPts) {
      const A=[];
      for(let i=0;i<4;i++){
        const [x,y]=dstPts[i], [u,v]=srcPts[i];
        A.push([x,y,1,0,0,0,-u*x,-u*y,u]);
        A.push([0,0,0,x,y,1,-v*x,-v*y,v]);
      }
      for(let col=0;col<8;col++){
        let pivot=col; for(let r=col+1;r<8;r++) if(Math.abs(A[r][col])>Math.abs(A[pivot][col])) pivot=r;
        [A[col],A[pivot]]=[A[pivot],A[col]]; const div=A[col][col]; if(Math.abs(div)<1e-9) throw new Error('The paper is too tilted to read reliably. Hold the camera more directly above the sheet and try again.');
        for(let c=col;c<9;c++) A[col][c]/=div;
        for(let r=0;r<8;r++){ if(r===col)continue; const f=A[r][col]; for(let c=col;c<9;c++) A[r][c]-=f*A[col][c]; }
      }
      const h=A.map(r=>r[8]); h.push(1); return h;
    },

    map(H,x,y){ const d=H[6]*x+H[7]*y+H[8]; return {x:(H[0]*x+H[1]*y+H[2])/d, y:(H[3]*x+H[4]*y+H[5])/d}; },

    transformCanonicalPoint(x, y, transform = 'identity') {
      // The four registration squares are geometrically symmetric. Some mobile
      // browsers/cameras can therefore deliver a horizontally mirrored frame
      // without the markers revealing it. That exact failure makes A look like D
      // (and B like C). Keep the correction explicit so every downstream reader
      // uses the same canonical orientation.
      let u=(x-52)/896,v=(y-52)/1310;
      const mirrored=transform.startsWith('mirror');
      if(mirrored)u=1-u;
      const rotation=Number(transform.replace('mirror','').replace('rotate',''))||0;
      if(transform==='flipX')u=1-u;
      if(transform==='flipY')v=1-v;
      if(rotation===90)[u,v]=[1-v,u];
      if(rotation===180)[u,v]=[1-u,1-v];
      if(rotation===270)[u,v]=[v,1-u];
      return {x:52+u*896,y:52+v*1310};
    },

    extractNameRegion(canvas, H, orientationTransform = 'identity', region = null) {
      // Canonical GradeDock sheet coordinates for the handwritten Name line.
      // We intentionally stop just above the printed underline so OCR sees
      // mostly handwriting instead of a long horizontal rule.
      const {x0=118,y0=142,x1=604,y1=190}=region||{};
      const scale = 3;
      const out = document.createElement('canvas');
      out.width = Math.round((x1 - x0) * scale);
      out.height = Math.round((y1 - y0) * scale);
      const octx = out.getContext('2d', { willReadFrequently: true });
      const src = canvas.getContext('2d', { willReadFrequently: true });
      const srcImg = src.getImageData(0, 0, canvas.width, canvas.height);
      const dst = octx.createImageData(out.width, out.height);
      const sp = srcImg.data, dp = dst.data;

      for (let oy = 0; oy < out.height; oy++) {
        const cy = y0 + oy / scale;
        for (let ox = 0; ox < out.width; ox++) {
          const cx = x0 + ox / scale;
          const t = this.transformCanonicalPoint(cx, cy, orientationTransform);
          const p = this.map(H, t.x, t.y);
          const sx = Math.max(0, Math.min(canvas.width - 1, Math.round(p.x)));
          const sy = Math.max(0, Math.min(canvas.height - 1, Math.round(p.y)));
          const si = (sy * canvas.width + sx) * 4;
          const di = (oy * out.width + ox) * 4;
          const g = Math.round(sp[si] * .299 + sp[si + 1] * .587 + sp[si + 2] * .114);
          // Gentle contrast boost for pencil/pen handwriting while keeping paper white.
          const v = g < 205 ? Math.max(0, Math.round((g - 45) * 1.22)) : 255;
          dp[di] = dp[di + 1] = dp[di + 2] = v;
          dp[di + 3] = 255;
        }
      }
      octx.putImageData(dst, 0, 0);
      return out;
    },

    async readIdentification(crop) {
      if (!crop || !window.Tesseract?.createWorker) return '';
      try {
        if(!this._idWorkerPromise) this._idWorkerPromise=window.Tesseract.createWorker('eng').then(async w=>{await w.setParameters({tessedit_pageseg_mode:'7',preserve_interword_spaces:'1'});return w;});
        const worker=await this._idWorkerPromise;
        const r=await worker.recognize(crop);
        return String(r?.data?.text||'').replace(/\s+/g,' ').trim().slice(0,500);
      } catch(e){ console.warn('Identification OCR unavailable',e); return ''; }
    },
    async readStudentName(canvas, H, orientationTransform = 'identity', region = null) {
      if (!window.Tesseract?.createWorker) {
        return { text: '', available: false, reason: 'OCR library unavailable' };
      }
      try {
        if (!this._ocrWorkerPromise) {
          this._ocrWorkerPromise = window.Tesseract.createWorker('eng').then(async worker => {
            await worker.setParameters({
              tessedit_pageseg_mode: '7',
              preserve_interword_spaces: '1',
              tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz .'-"
            });
            return worker;
          });
        }
        const worker = await this._ocrWorkerPromise;
        const nameCanvas = this.extractNameRegion(canvas, H, orientationTransform, region);
        const result = await worker.recognize(nameCanvas);
        let text = String(result?.data?.text || '')
          .replace(/[_|]+/g, ' ')
          .replace(/[^A-Za-z .'-]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        // Avoid filling obvious OCR noise into the name field.
        const letters = (text.match(/[A-Za-z]/g) || []).length;
        if (letters < 2) text = '';
        return { text, available: true, confidence: Number(result?.data?.confidence || 0), crop: nameCanvas };
      } catch (err) {
        console.warn('Name OCR failed:', err);
        return { text: '', available: true, reason: err?.message || 'Name OCR failed' };
      }
    },

    // Build a local-contrast copy of the photo for scanner measurements.
    // Lighting / gray photocopy backgrounds are flattened while faint printed
    // circle borders and row lines get darker. The original image is retained
    // for student-name OCR and never modified.
    enhanceForScanning(canvas) {
      if (!this._enhancementCache) this._enhancementCache = new WeakMap();
      if (this._enhancementCache.has(canvas)) return this._enhancementCache.get(canvas);
      const width=canvas.width, height=canvas.height;
      if (!width || !height) throw new Error('Photo has no image pixels.');
      const source=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,width,height);
      // Estimate slow illumination changes from a small, uniformly sampled
      // image. This avoids expensive full-resolution neighborhood searches.
      const down=Math.max(4,Math.ceil(Math.max(width,height)/320));
      const bw=Math.max(2,Math.ceil(width/down)),bh=Math.max(2,Math.ceil(height/down));
      const tiny=document.createElement('canvas');tiny.width=bw;tiny.height=bh;
      const tc=tiny.getContext('2d',{willReadFrequently:true});
      tc.drawImage(canvas,0,0,bw,bh);
      const pixels=tc.getImageData(0,0,bw,bh).data;
      const integ=new Float64Array((bw+1)*(bh+1));
      const st=bw+1;
      for(let y=0;y<bh;y++){
        let sum=0;
        for(let x=0;x<bw;x++){
          const k=(y*bw+x)*4;
          sum+=pixels[k]*.299+pixels[k+1]*.587+pixels[k+2]*.114;
          integ[(y+1)*st+x+1]=integ[y*st+x+1]+sum;
        }
      }
      const radius=Math.max(6,Math.round(60/down));
      const background=new Float32Array(bw*bh);
      for(let y=0;y<bh;y++){
        const y0=Math.max(0,y-radius),y1=Math.min(bh-1,y+radius);
        for(let x=0;x<bw;x++){
          const x0=Math.max(0,x-radius),x1=Math.min(bw-1,x+radius);
          background[y*bw+x]=(integ[(y1+1)*st+x1+1]-integ[y0*st+x1+1]
            -integ[(y1+1)*st+x0]+integ[y0*st+x0])/((x1-x0+1)*(y1-y0+1));
        }
      }
      const result=document.createElement('canvas');result.width=width;result.height=height;
      const output=result.getContext('2d',{willReadFrequently:true});
      const frame=output.createImageData(width,height);
      const original=source.data, dest=frame.data;
      for(let y=0;y<height;y++){
        const by=Math.min(bh-1,Math.floor(y/down)),y2=Math.min(bh-1,by+1),fy=y/down-by;
        for(let x=0;x<width;x++){
          const bx=Math.min(bw-1,Math.floor(x/down)),x2=Math.min(bw-1,bx+1),fx=x/down-bx;
          const a=background[by*bw+bx]*(1-fx)+background[by*bw+x2]*fx;
          const b=background[y2*bw+bx]*(1-fx)+background[y2*bw+x2]*fx;
          const bg=a*(1-fy)+b*fy;
          const i=(y*width+x)*4;
          const gray=original[i]*.299+original[i+1]*.587+original[i+2]*.114;
          const detail=Math.max(0,bg-gray-2);
          // Saturate the page to white and darken only *locally darker*
          // features. Contrast boost is bounded so JPEG noise is not amplified
          // into false filled bubbles; bubble decisions still have safeguards.
          const improved=Math.max(0,Math.min(255,255-2.55*detail));
          dest[i]=dest[i+1]=dest[i+2]=improved;
          dest[i+3]=255;
        }
      }
      output.putImageData(frame,0,0);
      this._enhancementCache.set(canvas,result);
      return result;
    },

    // Produce an upright color image in the exact coordinates of the saved sheet.
    // OpenCV is optional; the identical inverse transform has a local JS fallback.
    rectifySheet(canvas,L,H,orientation) {
      const w=Math.round(L.width||1000),h=Math.round(L.height||1414);
      const corners=L.markers.map(m=>[m.x,m.y]);
      const source=corners.map(([x,y])=>{const p=this.transformCanonicalPoint(x,y,orientation);const q=this.map(H,p.x,p.y);return [q.x,q.y];});
      const M=this.solveHomography(corners,source);
      const out=document.createElement('canvas');out.width=w;out.height=h;
      const cv=window.GradeDockCV||window.cv;
      if(cv&&typeof cv.matFromArray==='function'&&typeof cv.warpPerspective==='function'){
        let input,output,m;
        try{
          input=cv.imread(canvas);output=new cv.Mat();m=cv.matFromArray(3,3,cv.CV_64F,M);
          cv.warpPerspective(input,output,m,new cv.Size(w,h),cv.INTER_LINEAR|cv.WARP_INVERSE_MAP,cv.BORDER_CONSTANT,new cv.Scalar(255,255,255,255));
          cv.imshow(out,output);return {canvas:out,engine:'OpenCV'};
        }catch(_){ /* A failed optional library must never block scanning. */ }
        finally{for(const mat of [input,output,m])mat?.delete?.();}
      }
      const sw=canvas.width,sh=canvas.height,src=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,sw,sh).data;
      const c=out.getContext('2d',{willReadFrequently:true}),image=c.createImageData(w,h),d=image.data;
      for(let y=0;y<h;y++){
        let nx=M[1]*y+M[2],ny=M[4]*y+M[5],den=M[7]*y+M[8];
        for(let x=0;x<w;x++,nx+=M[0],ny+=M[3],den+=M[6]){
          const i=(y*w+x)*4,sx=nx/den,sy=ny/den;
          if(!Number.isFinite(sx)||!Number.isFinite(sy)||sx<0||sy<0||sx>sw-1||sy>sh-1){d[i]=d[i+1]=d[i+2]=d[i+3]=255;continue;}
          const x0=Math.floor(sx),y0=Math.floor(sy),x1=Math.min(sw-1,x0+1),y1=Math.min(sh-1,y0+1),fx=sx-x0,fy=sy-y0;
          const a=(y0*sw+x0)*4,b=(y0*sw+x1)*4,e=(y1*sw+x0)*4,f=(y1*sw+x1)*4;
          for(let k=0;k<3;k++)d[i+k]=((src[a+k]*(1-fx)+src[b+k]*fx)*(1-fy)+(src[e+k]*(1-fx)+src[f+k]*fx)*fy);
          d[i+3]=255;
        }
      }
      c.putImageData(image,0,0);return {canvas:out,engine:'Local JS'};
    },

    analyze(canvas, exam, answerKey=[], options={}) {
      const markers = options.markers || this.findMarkers(canvas);
      if (!Array.isArray(markers) || markers.length !== 4 || markers.some(p => !Number.isFinite(p.x)||!Number.isFinite(p.y))) {
        throw new Error('The printed sheet could not be aligned. Try again with the entire paper visible.');
      }
      const polygonArea = Math.abs((markers[0].x*markers[1].y-markers[0].y*markers[1].x) +
        (markers[1].x*markers[3].y-markers[1].y*markers[3].x) +
        (markers[3].x*markers[2].y-markers[3].y*markers[2].x) +
        (markers[2].x*markers[0].y-markers[2].y*markers[0].x))/2;
      if (polygonArea < canvas.width*canvas.height*.045)
        throw new Error('The paper appears too far away or partly outside the photo. Move closer while keeping the entire page visible.');
      const src = markers.map(m => [m.x, m.y]);
      const L = exam.sheet_layout ? window.GradeDockDesigner.layout(exam) : window.GradeDockSheet.layout(Number(exam.question_count), Number(exam.choice_count), exam.tf_items, exam.id_items);
      const dst = L.markers.map(m => [m.x, m.y]);
      const H = this.solveHomography(dst, src);

      const enhanced=this.enhanceForScanning(canvas);
      const ctx = enhanced.getContext('2d', { willReadFrequently: true });
      const image = ctx.getImageData(0, 0, enhanced.width, enhanced.height);
      let pix = image.data;
      // The enhanced copy reveals faint outlines, but its local-contrast filter
      // also exaggerates JPEG halos. Never use it for choosing a filled letter.
      let rawPix = canvas.getContext('2d', { willReadFrequently: true })
        .getImageData(0, 0, canvas.width, canvas.height).data;

      // Registration is geometric. Never require OCR of tiny item numbers:
      // even GradeDock-generated sheets lose that detail in ordinary phone photos.
      // The printed bubble circles and section frames provide stronger landmarks.

      const clamp = (v, a=0, b=1) => Math.max(a, Math.min(b, v));
      const quantile = (values, q) => {
        if (!values.length) return 0;
        const a = [...values].sort((x, y) => x - y);
        const pos = (a.length - 1) * q;
        const lo = Math.floor(pos), hi = Math.ceil(pos);
        if (lo === hi) return a[lo];
        const t = pos - lo;
        return a[lo] * (1 - t) + a[hi] * t;
      };
      const median = values => quantile(values, .5);

      // Bilinear sampling is noticeably more stable than rounding to one source
      // pixel when a phone photo is skewed. This reduces false choice shifts near
      // bubble edges after perspective correction.
      const grayAtSource = (x, y, pixelData = pix) => {
        x = clamp(x, 0, canvas.width - 1);
        y = clamp(y, 0, canvas.height - 1);
        const x0 = Math.floor(x), y0 = Math.floor(y);
        const x1 = Math.min(canvas.width - 1, x0 + 1), y1 = Math.min(canvas.height - 1, y0 + 1);
        const tx = x - x0, ty = y - y0;
        const g = (xx, yy) => {
          const i = (yy * canvas.width + xx) * 4;
          return pixelData===pix?pixelData[i]:pixelData[i]*.299+pixelData[i+1]*.587+pixelData[i+2]*.114;
        };
        const a = g(x0,y0) * (1-tx) + g(x1,y0) * tx;
        const b = g(x0,y1) * (1-tx) + g(x1,y1) * tx;
        return a * (1-ty) + b * ty;
      };
      // Registration squares are symmetric: they locate the sheet, but do not
      // establish its reading direction. Compare the actual *printed layout*
      // across all 8 orientations; no OCR, tiny number decoding or answer-key
      // matching is used. Circle outlines, box borders and header rules are
      // independent of whether the student shaded A, B, C, or D.
      const orientationScore = (transform) => {
        const at=(x,y)=>{
          const xy=this.transformCanonicalPoint(x,y,transform);
          const p=this.map(H,xy.x,xy.y);
          return grayAtSource(p.x,p.y);
        };
        let ringTotal=0, rings=0;
        const step=Math.max(1,Math.floor(L.items.length/20));
        for(let n=0;n<L.items.length;n+=step){
          const item=L.items[n];
          if(item.identification){
            const b=item.writeBox;
            for(let x=b.x+12;x<b.x+b.w-10;x+=22){
              for(const [yy,dy] of [[b.y,-5],[b.y+b.h,5]]){
                ringTotal+=clamp((at(x,yy+dy)-Math.min(at(x,yy-1),at(x,yy),at(x,yy+1)))/90,-.6,1);rings++;
              }
            }
          }
          for(const b of item.bubbles){
            for(let k=0;k<12;k++){
              const a=k*Math.PI/6,co=Math.cos(a),si=Math.sin(a);
              // Printed ring has radius 12. The area immediately outside it
              // should be paper regardless of the filled choice.
              const radius=b.r||12;
              const inside=at(b.x+radius*co,b.y+radius*si);
              const outside=at(b.x+(radius+6)*co,b.y+(radius+6)*si);
              ringTotal+=clamp((outside-inside)/90,-.6,1);
              rings++;
            }
          }
        }
        // Top header and rectangular answer panels are not rotationally
        // symmetric. Compare known dark border lines with nearby white paper.
        let frameTotal=0,frames=0;
        const edge=(x,y,ox,oy)=>{
          frameTotal+=clamp((at(x+ox,y+oy)-at(x,y))/90,-.6,1);
          frames++;
        };
        // Top name / section lines and direction-box border.
        if(L.custom&&exam.sheet_layout?.headerPositions&&L.headerLines){for(const l of L.headerLines.slice(0,3)){for(let x=l.x+9;x<l.end-7;x+=25)edge(x,l.y,0,-6);}}else{
        for(let x=125;x<595;x+=25)edge(x,190,0,-8);
        for(let x=692;x<916;x+=25)edge(x,190,0,-8);
        for(let x=86;x<918;x+=28)edge(x,215,0,-8);}
        // Both column outlines; different positions for single-column exams.
        const lefts=L.columns===2?[58,526]:[252];
        const widths=L.columns===2?[416,416]:[496];
        for(let j=0;j<lefts.length;j++){
          const left=lefts[j],right=left+widths[j];
          for(let y=370;y<1240;y+=38){
            edge(left,y,9,0);edge(right,y,-9,0);
          }
          for(let x=left+24;x<right-14;x+=27)edge(x,334,0,8);
        }
        // The centered exam title is printed near the top, not at the bottom.
        // Its coarse ink density breaks a 180-degree ambiguity when thin
        // circles have become too faint for the ring score alone.
        const band=(y0,y1)=>{
          let ink=0,n=0;
          for(let y=y0;y<y1;y+=4)for(let x=160;x<840;x+=9){
            ink+=Math.max(0,240-at(x,y));n++;
          }
          return ink/(Math.max(1,n)*255);
        };
        const heading=band(75,150)-band(1280,1350);
        return {transform, ring:ringTotal/Math.max(1,rings),frame:frameTotal/Math.max(1,frames),
          score:.75*ringTotal/Math.max(1,rings)+.25*frameTotal/Math.max(1,frames)
            +clamp(heading*0.8,-.07,.07)};
      };
      const orientationCandidates=['identity','rotate90','rotate180','rotate270',
        'mirror0','mirror90','mirror180','mirror270']
        .map(orientationScore).sort((a,b)=>b.score-a.score);
      // The teacher-selected exam supplies the exact geometry. The printed form
      // identifier is informational only; a faint or absent code must not block scanning.
      const winner=orientationCandidates[0],runnerUp=orientationCandidates[1];
      // Do not reject a photograph because fine print is blurry. When the
      // structural score is inconclusive the sheet may be blurred, too small,
      // or missing; grading still has the independent circle alignment gate
      // below, and every low-confidence answer must be reviewed manually.
      const orientationTransform=winner.transform;
      const orientationAmbiguous=winner.score<.045 || winner.score-runnerUp.score<.014;
      const normalOrientationScore=orientationCandidates.find(x=>x.transform==='identity').score;
      const mirroredOrientationScore=orientationCandidates.find(x=>x.transform==='mirror0').score;

      // All bubble measurements now use a real rectified image, rather than
      // sampling a differently skewed source position for each pixel.
      const rectified=this.rectifySheet(canvas,L,H,orientationTransform);
      canvas=rectified.canvas;
      rawPix=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height).data;
      const normalized=this.enhanceForScanning(canvas);
      pix=normalized.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height).data;
      const mapCanonical=(x,y)=>({x,y});

      // Register the printed circle outlines, never the student's chosen answer.
      // Row and individual-circle offsets stay below half the choice spacing.
      const rowOffsets = new Map();
      const bubbleOffsets = new Map();
      let alignedRows = 0;
      const ringDirections=Array.from({length:24},(_,k)=>[Math.cos(k*Math.PI/12),Math.sin(k*Math.PI/12)]);
      // Fit actual circular ink contours around expected positions. A radial
      // peak across many angles is stronger evidence than a single dark pixel.
      const ringFit=(b,ox,oy,radius=b.r||12)=>{
        const cx=b.x+ox,cy=b.y+oy,r=radius,peaks=[];
        for(const [co,si] of ringDirections){
          const at=d=>grayAtSource(cx+co*d,cy+si*d);
          const dark=Math.min(at(r-.8),at(r),at(r+.8));
          const outside=(at(r+3)+at(r+4.5))*.5;
          peaks.push(Math.max(0,outside-dark)/255);
        }
        // Lower quartile guards against matching text or one-sided shadows.
        const sorted=peaks.sort((a,b)=>a-b);
        return .65*sorted.reduce((a,b)=>a+b,0)/sorted.length+.35*sorted[5];
      };
      // Paper curl can move a row more than a few pixels after a four-corner
      // warp. Search less than half a row/choice spacing, then refine each ring.
      const rowGap=L.rows>1?(L.rowBottom-L.rowTop)/(L.rows-1):48;
      const maxY=L.custom?Math.min(8,Math.max(2,Math.floor(rowGap*.22)||4)):Math.min(18,Math.floor(rowGap*.36));
      for(const item of L.items){
        if(item.identification) { rowOffsets.set(item.number,{score:1,x:0,y:0}); alignedRows++; continue; }
        let best={score:-Infinity,x:0,y:0};
        const evaluate=(ox,oy)=>{
          const score=median(item.bubbles.map(b=>ringFit(b,ox,oy)))-.00002*(ox*ox+oy*oy);
          if(score>best.score)best={score,x:ox,y:oy};
        };
        // On a well-aligned sheet the local 3x3 fit is enough. Full search is
        // retained for weak rings, paper curl and camera perspective errors.
        for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++)evaluate(ox,oy);
        if(best.score<.30){
          for(let oy=-maxY;oy<=maxY;oy+=2)for(let ox=L.custom?-6:-16;ox<=(L.custom?6:16);ox+=2)evaluate(ox,oy);
          const coarse={...best};
          for(let oy=coarse.y-1;oy<=coarse.y+1;oy++)for(let ox=coarse.x-1;ox<=coarse.x+1;ox++)evaluate(ox,oy);
        }
        rowOffsets.set(item.number,best);
        if(best.score>.10)alignedRows++;
        for(const bubble of item.bubbles){
          let fit={score:-Infinity,x:best.x,y:best.y};
          const refine=(limit,skipInner=false)=>{for(let dy=-limit;dy<=limit;dy++)for(let dx=-limit;dx<=limit;dx++){
            if(skipInner&&Math.abs(dx)<=1&&Math.abs(dy)<=1)continue;
            const score=ringFit(bubble,best.x+dx,best.y+dy)-.001*(dx*dx+dy*dy);
            if(score>fit.score)fit={score,x:best.x+dx,y:best.y+dy};
          }};
          refine(1);if(fit.score<.30)refine(3,true);
          const nominal=bubble.r||12;
          let radius=nominal,contour=fit.score;
          for(const r of [nominal-1,nominal+1]){
            if(r<5)continue;
            const v=ringFit(bubble,fit.x,fit.y,r)-.012;
            if(v>contour){contour=v;radius=r;}
          }
          bubbleOffsets.set(bubble,{...fit,score:contour,radius});
        }
      }
      // Scan each printed number's row independently. The expected number is
      // known from GradeDock's own sheet layout; OCR of 8px digits is not an
      // accuracy requirement. Even if only a few outlines are detectable,
      // return the other rows for review rather than throwing away the sheet.
      const layoutUncertain = alignedRows < Math.ceil(L.items.length * .70);

      // Use local blue chroma as additional ink evidence, not a global color cutoff.
      const blueAtSource=(x,y)=>{
        x=clamp(x,0,canvas.width-1);y=clamp(y,0,canvas.height-1);
        const x0=Math.floor(x),y0=Math.floor(y),x1=Math.min(canvas.width-1,x0+1),y1=Math.min(canvas.height-1,y0+1),tx=x-x0,ty=y-y0;
        const at=(xx,yy)=>{const i=(yy*canvas.width+xx)*4;return rawPix[i+2]-(rawPix[i]+rawPix[i+1])*.5;};
        return (at(x0,y0)*(1-tx)+at(x1,y0)*tx)*(1-ty)+(at(x0,y1)*(1-tx)+at(x1,y1)*tx)*ty;
      };
      // Measure raw ink against the local paper, not a global black/white
      // cutoff. The printed outline and any inside letter are excluded.
      const inkOffsets=[true,false].map(empty=>{const pts=[];for(let dy=-9;dy<=9;dy++)for(let dx=-9;dx<=9;dx++){
        if(dx*dx+dy*dy>81||(!empty&&Math.abs(dx)<=5.5&&Math.abs(dy)<=7.5))continue;
        pts.push([dx/12,dy/12,(dy>=0?2:0)+(dx>=0?1:0),(dy+10)*21+dx+10]);
      }return pts;});
      const bubbleInk=(cx,cy,offset,b)=>{
        const radius=offset.radius||b.r||12, sample=(dx,dy)=>{
          const p=mapCanonical(cx+offset.x+dx,cy+offset.y+dy);
          return [grayAtSource(p.x,p.y,rawPix),blueAtSource(p.x,p.y)];
        };
        // Opposite pairs provide a robust local background even under a
        // lighting gradient. Skip the top/bottom centre where labels occur.
        const bg=[],bgBlue=[];
        for(let k=0;k<24;k++){
          const [co,si]=ringDirections[k];
          if(Math.abs(co)<.35)continue;
          const [gray,blue]=sample((radius+5)*co,(radius+5)*si);bg.push(gray);bgBlue.push(blue);
        }
        const paper=quantile(bg,.65), spread=quantile(bg,.8)-quantile(bg,.35);
        const span=Math.max(65,paper-20);
        const paperBlue=quantile(bgBlue,.5),blueSpread=quantile(bgBlue,.8)-quantile(bgBlue,.2),blueCutoff=Math.max(10,blueSpread*1.25+7);
        const cutoff=Math.max(4,span*.021,Math.min(25,spread*.75+3));
        const strongCutoff=Math.max(19,span*.115,cutoff*1.9);
        let count=0,dark=0,strong=0,contrast=0,markedContrast=0,blueCount=0,blueStrong=0;
        const mask=new Uint8Array(441);
        const sectors=Array.from({length:4},()=>({n:0,dark:0}));
        for(const [dx,dy,sector,index] of inkOffsets[b.empty?0:1]){
          const [gray,blue]=sample(dx*radius,dy*radius);
          const blueDelta=Math.max(0,blue-paperBlue);
          // A blue color cast on the paper alone is not a mark.
          const colored=blueDelta>=blueCutoff&&paper-gray>=Math.max(3,span*.012);
          if(colored){blueCount++;if(blueDelta>=Math.max(24,blueCutoff*1.6))blueStrong++;}
          const delta=Math.max(0,paper-gray,colored?blueDelta*.85:0);
          sectors[sector].n++;
          if(delta>=cutoff){dark++;sectors[sector].dark++;mask[index]=1;markedContrast+=clamp(delta/span);}
          if(delta>=strongCutoff)strong++;
          contrast+=clamp(delta/span);count++;
        }
        const coverage=count?dark/count:0, strongCoverage=count?strong/count:0, meanContrast=count?contrast/count:0;
        const supportedSectors=sectors.filter(v=>v.n&&v.dark/v.n>=.30).length;
        // Connected ink is stronger evidence than isolated sensor noise. A
        // stroke need not cross the centre or cover every quadrant. Multiple
        // separate strokes and white gaps are allowed.
        let coherent=0,largest=0;
        const neighbors=[-21,21,-1,1,-22,-20,20,22];
        for(let i=0;i<mask.length;i++)if(mask[i]){
          let adjacent=0;for(const step of neighbors)adjacent+=mask[i+step]||0;
          if(adjacent>=2)coherent++;
        }
        const visited=new Uint8Array(441),stack=[];
        for(let i=0;i<mask.length;i++)if(mask[i]&&!visited[i]){
          let area=0;visited[i]=1;stack.push(i);
          while(stack.length){const k=stack.pop();area++;for(const step of neighbors){const j=k+step;if(mask[j]&&!visited[j]){visited[j]=1;stack.push(j);}}}
          largest=Math.max(largest,area);
        }
        const connected=count?largest/count:0,coherentCoverage=count?coherent/count:0,markMean=dark?markedContrast/dark:0;
        const blueCoverage=count?blueCount/count:0,blueStrongCoverage=count?blueStrong/count:0;
        return {score:.42*coverage+.36*clamp(meanContrast*2.5)+.22*coherentCoverage,coverage,strongCoverage,meanContrast,supportedSectors,paper,total:count,cutoff,spread,connected,coherentCoverage,markMean,blueCoverage,blueStrongCoverage};
      };
      const measured=L.items.map(item=>({item,raw:item.bubbles.map(b=>{
        const metric=bubbleInk(b.x,b.y,bubbleOffsets.get(b),b);
        const fit=bubbleOffsets.get(b);
        return {choice:b.choice,score:metric.score,metric,location:{x:b.x+fit.x,y:b.y+fit.y,r:fit.radius||b.r||12,fit:fit.score}};
      })}));
      const markThreshold=.030,lightMarkThreshold=.065,strongMarkThreshold=.09,discriminationMargin=.024;
      const noise=0,globalBase=0;

      const detected = [];
      let uncertain = 0, correct = 0;

      for (const row of measured) {
        if(row.item.identification){
          const b=row.item.writeBox, crop=document.createElement('canvas');
          crop.width=Math.round((b.w-6)*2); crop.height=Math.round((b.h-4)*2);
          const cc=crop.getContext('2d'), data=cc.createImageData(crop.width,crop.height);
          for(let y=0;y<crop.height;y++)for(let x=0;x<crop.width;x++){
            const p=mapCanonical(b.x+3+x/2,b.y+2+y/2), g=grayAtSource(p.x,p.y,rawPix), i=(y*crop.width+x)*4;
            data.data[i]=data.data[i+1]=data.data[i+2]=g;data.data[i+3]=255;
          }
          cc.putImageData(data,0,0); uncertain++;
          detected.push({question:row.item.number, identification:true, rowConfidence:orientationAmbiguous?0:100, answer:'',key:answerKey[row.item.number-1]||'',isCorrect:false,state:'low',scores:[],crop:orientationAmbiguous?'':crop.toDataURL('image/png')});
          continue;
        }
        const scores = row.raw.map(x => ({...x,rawScore:x.score})).sort((a,b)=>b.score-a.score);
        const best=scores[0], second=scores[1];
        const margin=best.score-second.score;
        const plausible=x=>{const m=x.metric;return m.coherentCoverage>=.030&&m.connected>=.025&&m.meanContrast>=.004&&m.markMean>=.023;};
        const confident=x=>{const m=x.metric;return plausible(x)&&(
          // Partial blue ballpoint fills and white gaps are accepted.
          (m.blueCoverage>=.09&&m.blueStrongCoverage>=.035&&m.coherentCoverage>=.075&&m.connected>=.045)||
          // Faint but broadly distributed pencil.
          (m.coherentCoverage>=.24&&m.connected>=.10&&m.markMean>=Math.max(.029,m.cutoff/Math.max(65,m.paper-20)*1.12))||
          // Incomplete, uneven shading, including separated strokes.
          (m.coherentCoverage>=.10&&m.connected>=.05&&m.markMean>=.058&&m.meanContrast>=.009)||
          // A small, darker, coherent mark (roughly a tenth of the writable area).
          (m.strongCoverage>=.045&&m.coherentCoverage>=.055&&m.connected>=.035&&m.markMean>=.13&&m.meanContrast>=.011)
        );};
        const separated=margin>=discriminationMargin&&best.score>=second.score*1.35;
        let answer='',state='blank';
        if(confident(best)&&confident(second)){
          state='multiple';
        }else if(plausible(best)){
          answer=best.choice;
          // A plausible competing stroke must not be silently discarded.
          // Very weak stray traces stay in review rather than forcing a letter.
          const competing=plausible(second)&&second.score>=Math.max(.065,best.score*.25);
          state=confident(best)&&separated&&!competing?'ok':'low';
        }else if(best.score>=markThreshold&&best.metric.meanContrast>=.007){
          answer=separated?best.choice:'';state='low';
        }
        const alignmentConfidence = rowOffsets.get(row.item.number).score;
        if (alignmentConfidence <= .10 || orientationAmbiguous || (answer && (best.location?.fit||0)<.08)) {
          // Keep a tentative filled A-D letter if only this row's thin printed
          // outline was faint. It is NEVER automatically scored: the teacher
          // must confirm the numbered row manually. If page orientation is
          // ambiguous, even a tentative letter is unsafe.
          if (orientationAmbiguous) answer = '';
          state = 'low';
        }
        if (state!=='ok') uncertain++;

        const key = answerKey[row.item.number - 1] || '';
        const isCorrect = state === 'ok' && answer === key;
        if (isCorrect) correct++;
        detected.push({
          question: row.item.number,
          rowConfidence: Math.round(Math.max(0, Math.min(100, alignmentConfidence * 100))),
          tentative: state === 'low',
          answer,
          key,
          isCorrect,
          state,
          scores,
          thresholds: {
            mark: markThreshold,
            light: lightMarkThreshold,
            strong: strongMarkThreshold,
            discrimination: discriminationMargin
          }
        });
      }

      const confidence = Math.round(100 * (L.items.length - uncertain) / L.items.length);
      const diagnostics={corrected:rectified.canvas,normalized,engine:rectified.engine,markers:L.markers,orientation:orientationTransform,rows:detected.map(row=>({question:row.question,answer:row.answer,state:row.state,bubbles:row.scores.map(b=>({choice:b.choice,score:b.score,coverage:b.metric.coverage,location:b.location}))}))};
      return {
        markers,
        answers: detected,
        correct,
        total: L.items.length,
        percentage: Math.round(correct / L.items.length * 10000) / 100,
        uncertain,
        confidence,
        homography: H,
        orientationTransform,
        cameraMirrorCorrected: orientationTransform !== 'identity',
        orientationAmbiguous,
        nameRegion:L.nameRegion||null,
        readingMode: 'rectified-contour-rows',
        diagnostics,
        layoutUncertain,
        requiresIndividualReview: layoutUncertain || orientationAmbiguous || detected.some(row => row.rowConfidence <= 10),
        orientationScores: { normal: normalOrientationScore, mirrored: mirroredOrientationScore },
        alignment: { alignedRows, totalRows: L.items.length },
        sensitivity: {
          markThreshold,
          lightMarkThreshold,
          strongMarkThreshold,
          discriminationMargin,
          noise,
          globalBase
        }
      };
    }
  };
  window.GradeDockScanner=Scanner;
})();
