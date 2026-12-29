const heading = document.createElement('h1');
heading.textContent = '你好，Meridian！';
document.getElementById('root').append(heading);
MeridianWeb.onThemeChanged(({ dark }) => { heading.style.color = dark ? '#e4e9f4' : '#223046'; });
