const ua=navigator.userAgent;
const edge=/Edg(?:e|A|iOS)?\//.test(ua);
const platform=/Macintosh/.test(ua)?['https://cdn.simpleicons.org/apple/000000','macOS']:/Linux/.test(ua)&&!/Android/.test(ua)?['https://img.icons8.com/color/48/linux--v1.png','Linux']:null;
document.querySelectorAll('.pricing-cta img').forEach(img=>{if(img.alt==='Windows'&&platform){img.src=platform[0];img.alt=platform[1];}if(img.alt==='Google Chrome'&&edge){img.src='https://img.icons8.com/color/48/ms-edge-new.png';img.alt='Microsoft Edge';}});

