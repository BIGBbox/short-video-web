(function () {
  try {
    var saved = localStorage.getItem('video-quality');
    if (saved !== '720p' && saved !== '1080p' && saved !== 'original') return;
    var inputs = document.querySelectorAll('input[name="quality"]');
    for (var i = 0; i < inputs.length; i++) inputs[i].checked = inputs[i].value === saved;
  } catch (e) {}
})();
