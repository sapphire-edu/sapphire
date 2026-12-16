(function () {
  var dataNode = document.getElementById("demo-data");
  if (!dataNode) return;
  var data;
  try {
    data = JSON.parse(dataNode.textContent);
  } catch (error) {
    return;
  }

  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ── Timetable ──────────────────────────────────────────────────────────────

  function initTimetable() {
    var table = document.querySelector("[data-tt]");
    if (!table) return;
    var readout = document.querySelector("[data-tt-readout]");
    var buttons = Array.prototype.slice.call(document.querySelectorAll("[data-week]"));
    var days = data.timetable.days;
    var periods = data.timetable.periods;
    var todayIndex = data.timetable.todayIndex;
    var breaks = data.timetable.breaks;
    var scroller = document.querySelector("[data-tt-table]");
    var figure = table.closest("figure");
    var mobile = document.createElement("div");
    mobile.className = "tt__mobile";
    var chips = document.createElement("div");
    chips.className = "seg tt__chips";
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Timetable day");
    var list = document.createElement("ol");
    list.className = "tt__list";
    mobile.appendChild(chips);
    mobile.appendChild(list);
    if (figure) figure.insertBefore(mobile, scroller ? scroller.nextSibling : null);
    var dayButtons = [];
    var currentRotation = data.timetable.rotationA;
    var currentDay = todayIndex;

    function renderDay(dayIndex) {
      list.textContent = "";
      var rotation = currentRotation;
      for (var p2 = 0; p2 < periods.length; p2 += 1) {
        if (p2 === 2 || p2 === 4) {
          var brk = p2 === 2 ? breaks.after2 : breaks.after4;
          var brkItem = document.createElement("li");
          brkItem.className = "tt__listbreak";
          brkItem.textContent = brk.label + " · " + brk.from + "–" + brk.to;
          list.appendChild(brkItem);
        }
        var subject = rotation[dayIndex][p2];
        var item = document.createElement("li");
        item.className = "tt__listrow";
        item.innerHTML = '<span class="tt__listtime">' + periods[p2].start + '<span class="tt__listperiod">P' + periods[p2].n + '</span></span>' +
          '<span class="tt__listbody"><span class="tt__subject">' + subject + '</span><span class="tt__meta">' + data.timetable.rooms[subject] + " · " + data.timetable.teachers[subject] + "</span></span>";
        list.appendChild(item);
      }
      dayButtons.forEach(function (button, index) {
        button.setAttribute("aria-pressed", String(index === dayIndex));
      });
    }

    days.forEach(function (day, index) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "seg__btn";
      button.textContent = day;
      button.setAttribute("aria-pressed", String(index === todayIndex));
      button.addEventListener("click", function () {
        currentDay = index;
        renderDay(index);
      });
      chips.appendChild(button);
      dayButtons.push(button);
    });
    renderDay(todayIndex);
    buildWeek("A");
    document.documentElement.classList.add("tt-ready");

    function cellFor(rotation, dayIndex, periodIndex) {
      var subject = rotation[dayIndex][periodIndex];
      var room = data.timetable.rooms[subject];
      var teacher = data.timetable.teachers[subject];
      var cell = document.createElement("td");
      cell.className = "tt__cell" + (dayIndex === todayIndex ? " tt__cell--today" : "");
      cell.tabIndex = -1;
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("data-subject", subject);
      cell.setAttribute("data-room", room);
      cell.setAttribute("data-teacher", teacher);
      cell.setAttribute("data-day", String(dayIndex));
      cell.setAttribute("data-period", String(periodIndex));
      cell.setAttribute("aria-label", days[dayIndex] + ", period " + periods[periodIndex].n + ", " + subject + ", " + room + ", " + teacher);

      var name = document.createElement("span");
      name.className = "tt__subject";
      name.textContent = subject;
      var meta = document.createElement("span");
      meta.className = "tt__meta";
      meta.textContent = room + " · " + teacher;
      cell.appendChild(name);
      cell.appendChild(meta);
      return cell;
    }

    function describe(cell) {
      var dayIndex = Number(cell.getAttribute("data-day"));
      var periodIndex = Number(cell.getAttribute("data-period"));
      return days[dayIndex] + ", period " + periods[periodIndex].n + " · " + cell.getAttribute("data-subject") + " · " + cell.getAttribute("data-room") + " · " + cell.getAttribute("data-teacher");
    }

    function buildWeek(letter) {
      var rotation = letter === "B" ? data.timetable.rotationB : data.timetable.rotationA;
      currentRotation = rotation;
      renderDay(currentDay);
      var head = table.querySelector("thead tr");
      var body = table.querySelector("tbody");
      body.textContent = "";

      head.querySelectorAll("th").forEach(function (th, index) {
        if (index === 0) return;
        th.textContent = days[index - 1];
        th.classList.toggle("tt__today", index - 1 === todayIndex);
        if (index - 1 === todayIndex) {
          var mark = document.createElement("span");
          mark.className = "tt__todaymark";
          mark.textContent = "Today";
          th.appendChild(mark);
        }
      });

      for (var p = 0; p < periods.length; p += 1) {
        var row = document.createElement("tr");
        var head1 = document.createElement("th");
        head1.scope = "row";
        var num = document.createElement("span");
        num.className = "tt__num";
        num.textContent = periods[p].n;
        var time = document.createElement("span");
        time.className = "tt__time";
        time.textContent = periods[p].start;
        head1.appendChild(num);
        head1.appendChild(time);
        row.appendChild(head1);
        for (var d = 0; d < days.length; d += 1) row.appendChild(cellFor(rotation, d, p));
        body.appendChild(row);

        if (p === 1) body.appendChild(breakRow(breaks.after2));
        if (p === 3) body.appendChild(breakRow(breaks.after4));
      }

      var first = body.querySelector(".tt__cell--today") || body.querySelector(".tt__cell");
      if (first) first.tabIndex = 0;
      updateReadout(first);
    }

    function breakRow(brk) {
      var row = document.createElement("tr");
      row.className = "tt__breakrow";
      var cell = document.createElement("td");
      cell.className = "tt__break";
      cell.colSpan = days.length + 1;
      cell.textContent = brk.label + " · " + brk.from + "–" + brk.to;
      row.appendChild(cell);
      return row;
    }

    function updateReadout(cell) {
      if (!readout || !cell) return;
      readout.textContent = describe(cell);
    }

    table.addEventListener("mouseover", function (event) {
      var cell = event.target.closest(".tt__cell");
      if (cell) updateReadout(cell);
    });

    table.addEventListener("focusin", function (event) {
      var cell = event.target.closest(".tt__cell");
      if (cell) updateReadout(cell);
    });

    table.addEventListener("keydown", function (event) {
      var cell = event.target.closest(".tt__cell");
      if (!cell) return;
      var moves = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
      var move = moves[event.key];
      if (!move) return;
      var dayIndex = Number(cell.getAttribute("data-day")) + move[1];
      var periodIndex = Number(cell.getAttribute("data-period")) + move[0];
      var next = table.querySelector('[data-day="' + dayIndex + '"][data-period="' + periodIndex + '"]');
      if (!next) return;
      event.preventDefault();
      cell.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    });

    buttons.forEach(function (button) {
      button.addEventListener("click", function () {
        buttons.forEach(function (other) {
          other.setAttribute("aria-pressed", String(other === button));
        });
        buildWeek(button.getAttribute("data-week"));
      });
    });
  }

  // ── Chart ──────────────────────────────────────────────────────────────────

  function initChart() {
    var plot = document.querySelector("[data-chart]");
    if (!plot) return;
    var valueOut = document.querySelector("[data-chart-value]");
    var deltaOut = document.querySelector("[data-chart-delta]");
    var rowsOut = document.querySelector("[data-chart-rows]");
    var buttons = Array.prototype.slice.call(document.querySelectorAll("[data-range]"));
    var svgNS = "http://www.w3.org/2000/svg";

    var marks = data.marks;
    var series = data.series;
    var ranges = {
      "1m": function (d) {
        return d >= "2026-10-24";
      },
      "3m": function (d) {
        return d >= "2026-08-24";
      },
      all: function () {
        return true;
      },
    };

    var W = 640;
    var H = 240;
    var pad = { top: 16, right: 14, bottom: 28, left: 40 };

    function timeValue(date) {
      return Date.parse(date + "T00:00:00Z");
    }

    function render(range) {
      var keep = ranges[range] || ranges.all;
      var plotted = series.map(function (point, index) {
        return { point: point, mark: marks[index] };
      }).filter(function (row) {
        return keep(row.point.date);
      });
      if (plotted.length < 2) plotted = series.map(function (point, index) { return { point: point, mark: marks[index] }; }).slice(-2);
      var points = plotted.map(function (row) { return row.point; });

      var x0 = timeValue(points[0].date);
      var x1 = timeValue(points[points.length - 1].date);
      if (x1 === x0) x1 = x0 + 86400000;
      var values = points.map(function (p) {
        return p.average;
      });
      var lo = Math.floor(Math.min.apply(null, values) - 2);
      var hi = Math.ceil(Math.max.apply(null, values) + 2);

      var x = function (date) {
        return pad.left + ((timeValue(date) - x0) / (x1 - x0)) * (W - pad.left - pad.right);
      };
      var y = function (value) {
        return pad.top + (1 - (value - lo) / (hi - lo)) * (H - pad.top - pad.bottom);
      };

      var path = points
        .map(function (point, index) {
          return (index ? "L" : "M") + x(point.date).toFixed(1) + " " + y(point.average).toFixed(1);
        })
        .join(" ");
      var area = path + " L" + x(points[points.length - 1].date).toFixed(1) + " " + (H - pad.bottom) + " L" + x(points[0].date).toFixed(1) + " " + (H - pad.bottom) + " Z";

      var gridLines = "";
      for (var i = 0; i <= 3; i += 1) {
        var value = Math.round(lo + ((hi - lo) / 3) * i);
        var gy = y(value).toFixed(1);
        gridLines += '<line class="chart__grid" x1="' + pad.left + '" x2="' + (W - pad.right) + '" y1="' + gy + '" y2="' + gy + '"/>';
        gridLines += '<text class="chart__tick" x="' + (pad.left - 8) + '" y="' + (+gy + 4) + '" text-anchor="end">' + value + "%</text>";
      }

      var monthLabels = "";
      var seen = {};
      points.forEach(function (point) {
        var month = point.date.slice(0, 7);
        if (seen[month]) return;
        seen[month] = true;
        var label = new Date(point.date + "T00:00:00Z").toLocaleString("en-AU", { month: "short", timeZone: "UTC" });
        monthLabels += '<text class="chart__tick" x="' + x(point.date).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + label + "</text>";
      });

      var dots = points
        .map(function (point) {
          return '<circle class="chart__dot" cx="' + x(point.date).toFixed(1) + '" cy="' + y(point.average).toFixed(1) + '" r="2.6"><title>' + point.date + ": " + point.average + "%</title></circle>";
        })
        .join("");

      plot.innerHTML =
        '<svg class="chart__svg" viewBox="0 0 ' + W + " " + H + '" aria-hidden="true">' +
        gridLines +
        monthLabels +
        '<path class="chart__area" d="' + area + '"/>' +
        '<path class="chart__line" d="' + path + '"/>' +
        dots +
        "</svg>";

      plot.setAttribute("aria-label", "Weighted average over time, " + points[0].average + " to " + points[points.length - 1].average + " per cent across " + points.length + " plotted marks");
      if (valueOut) valueOut.textContent = points[points.length - 1].average.toFixed(1) + "%";
      if (deltaOut) {
        var delta = points[points.length - 1].average - points[0].average;
        deltaOut.textContent = (delta >= 0 ? "+" : "") + delta.toFixed(1) + "% over " + points.length + " marks";
        deltaOut.classList.toggle("is-down", delta < 0);
      }
      if (rowsOut) {
        rowsOut.textContent = "";
        plotted.forEach(function (entry) {
          var row = document.createElement("tr");
          var mark = entry.mark || {};
          [
            entry.point.date,
            (mark.subject ? mark.subject + " · " : "") + (mark.name || ""),
            (mark.percent !== undefined ? mark.percent + "%" : ""),
            entry.point.average + "%",
          ].forEach(function (text) {
            var cell = document.createElement("td");
            cell.textContent = text;
            row.appendChild(cell);
          });
          rowsOut.appendChild(row);
        });
      }
    }

    buttons.forEach(function (button) {
      button.addEventListener("click", function () {
        buttons.forEach(function (other) {
          other.setAttribute("aria-pressed", String(other === button));
        });
        render(button.getAttribute("data-range"));
      });
    });

    render("all");

    if (!reduceMotion && "IntersectionObserver" in window) {
      var line = plot.querySelector(".chart__line");
      if (line) {
        var length = line.getTotalLength();
        line.style.strokeDasharray = length;
        line.style.strokeDashoffset = length;
        var observer = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            line.style.transition = "stroke-dashoffset 900ms ease";
            line.style.strokeDashoffset = "0";
            observer.disconnect();
          });
        }, { threshold: 0.3 });
        observer.observe(plot);
      }
    }
  }

  // ── Calendar ───────────────────────────────────────────────────────────────

  function initCalendar() {
    var buttons = Array.prototype.slice.call(document.querySelectorAll(".cal__task"));
    var count = document.querySelector("[data-cal-count]");
    if (!buttons.length) return;

    function update() {
      var keys = {};
      buttons.forEach(function (button) {
        keys[button.getAttribute("data-key")] = button.getAttribute("aria-pressed") === "true";
      });
      var total = Object.keys(keys).length;
      var logged = Object.keys(keys).filter(function (key) {
        return keys[key];
      }).length;
      var left = total - logged;
      if (count) count.textContent = left === 0 ? "All logged" : left + " due";
      buttons.forEach(function (button) {
        var day = button.closest(".cal__day");
        if (day) day.classList.toggle("cal__day--logged", button.getAttribute("aria-pressed") === "true");
      });
    }

    buttons.forEach(function (button) {
      button.addEventListener("click", function () {
        var key = button.getAttribute("data-key");
        var next = button.getAttribute("aria-pressed") !== "true";
        buttons.forEach(function (other) {
          if (other.getAttribute("data-key") === key) other.setAttribute("aria-pressed", String(next));
        });
        update();
      });
    });

    update();
  }

  initTimetable();
  initChart();
  initCalendar();
})();
