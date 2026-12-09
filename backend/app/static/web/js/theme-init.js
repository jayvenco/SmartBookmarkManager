// Runs before first paint so the saved theme never flashes.
(function () {
  try {
    var t = localStorage.getItem("sbm.theme");
    if (t) document.documentElement.setAttribute("data-theme", t);
    var r = document.documentElement.style, v;
    if ((v = localStorage.getItem("sbm.font"))) r.setProperty("--font", JSON.parse(v));
    if ((v = localStorage.getItem("sbm.fs"))) r.setProperty("--fs", JSON.parse(v) + "px");
    if ((v = localStorage.getItem("sbm.tagScale"))) r.setProperty("--tag-scale", JSON.parse(v));
  } catch (e) {}
})();
