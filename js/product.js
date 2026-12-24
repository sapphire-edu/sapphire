(function () {
  var dataNode = document.getElementById("demo-data");
  if (!dataNode) return;
  var data;
  try {
    data = JSON.parse(dataNode.textContent);
  } catch (error) {
    return;
  }

  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  function letterGrade(value) {
    if (value === null || !isFinite(value)) return null;
    if (value >= 95) return "A+";
    if (value >= 90) return "A";
    if (value >= 85) return "A-";
    if (value >= 80) return "B+";
    if (value >= 75) return "B";
    if (value >= 70) return "B-";
    if (value >= 65) return "C+";
    if (value >= 60) return "C";
    if (value >= 55) return "C-";
    if (value >= 50) return "D";
    return "E";
  }

  function initWeek() {
    var links = document.querySelectorAll(".days a");
    var days = Array.from(links, function (link) { return document.querySelector(link.hash); });
    var rail = document.querySelector(".days");
    var current = -1;

    function follow() {
      var index = 0;
      while (index < days.length - 1 && days[index + 1].getBoundingClientRect().top <= window.innerHeight * .42) {
        index += 1;
      }
      if (index === current) return;
      current = index;
      links.forEach(function (link, i) {
        if (i === index) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      });
      rail.style.setProperty("--day", index);
    }

    follow();
    window.addEventListener("scroll", follow, { passive: true });
    window.addEventListener("resize", follow);

    if (!("IntersectionObserver" in window)) return;
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("in-view");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: .12 });
    document.querySelectorAll(".tt, .chart__plot, .cal, .board__list, .duo__visual").forEach(function (demo) {
      observer.observe(demo);
    });
  }

  function initTrace() {
    var graph = document.querySelector(".trace__graph");
    if (!graph) return;
    var marks = data.marks.filter(function (mark) { return mark.subject === "English"; });
    var buttons = graph.querySelectorAll("button");
    var tip = graph.querySelector(".trace__tip");
    var average = document.querySelector("[data-average]");
    var grade = average.nextElementSibling;
    var total = 0;
    var weight = 0;
    buttons.forEach(function (button, index) {
      var mark = marks[index];
      weight += mark.weight;
      total += mark.percent * mark.weight;
      var weighted = total / weight;
      button.setAttribute("aria-label", button.getAttribute("aria-label") + ", worth " + mark.weight + "%");
      function show() {
        if (button.getAttribute("aria-pressed") === "true") return;
        var from = tip.getBoundingClientRect();
        buttons.forEach(function (other) {
          other.setAttribute("aria-pressed", String(other === button));
        });
        tip.firstElementChild.textContent = mark.name;
        tip.querySelector("strong").textContent = mark.percent + "%";
        tip.lastElementChild.textContent = mark.weight + "% weight";
        average.textContent = weighted.toFixed(1) + "%";
        grade.textContent = letterGrade(weighted);
        grade.dataset.grade = grade.textContent.charAt(0);
        graph.dataset.point = index;
        if (!reduced.matches && tip.animate) {
          var to = tip.getBoundingClientRect();
          tip.animate([{ translate: (from.left - to.left) + "px " + (from.top - to.top) + "px" }, { translate: "0 0" }],
            { duration: 360, easing: "cubic-bezier(.16, 1, .3, 1)" });
          average.animate([{ transform: "translateY(8px)", opacity: .45 }, { transform: "none", opacity: 1 }], 240);
        }
      }
      button.addEventListener("click", show);
      button.addEventListener("focus", show);
      button.addEventListener("pointerenter", function (event) {
        if (event.pointerType === "mouse") show();
      });
    });
  }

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
          var brkText = document.createElement("span");
          brkText.textContent = brk.label + ", " + brk.from + " to " + brk.to;
          brkItem.appendChild(brkText);
          list.appendChild(brkItem);
        }
        var subject = rotation[dayIndex][p2];
        var item = document.createElement("li");
        item.className = "tt__listrow";
        item.setAttribute("data-subject", subject);
        item.innerHTML = '<span class="tt__listtime">' + periods[p2].start + '<span class="tt__listperiod">P' + periods[p2].n + '</span></span>' +
          '<span class="tt__listbody"><span class="tt__subject">' + subject + '</span><span class="tt__meta">' + data.timetable.rooms[subject] + ", " + data.timetable.teachers[subject] + "</span></span>";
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
      meta.textContent = room + ", " + teacher;
      cell.appendChild(name);
      cell.appendChild(meta);
      return cell;
    }

    function describe(cell) {
      var dayIndex = Number(cell.getAttribute("data-day"));
      var periodIndex = Number(cell.getAttribute("data-period"));
      return days[dayIndex] + ", period " + periods[periodIndex].n + ", " + cell.getAttribute("data-subject") + ", " + cell.getAttribute("data-room") + ", " + cell.getAttribute("data-teacher");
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
      table.setAttribute("role", "grid");
    }

    function breakRow(brk) {
      var row = document.createElement("tr");
      row.className = "tt__breakrow";
      var cell = document.createElement("td");
      cell.className = "tt__break";
      cell.colSpan = days.length + 1;
      var label = document.createElement("span");
      label.textContent = brk.label + ", " + brk.from + " to " + brk.to;
      cell.appendChild(label);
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
    var H = 320;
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
      var lastTickX = -Infinity;
      points.forEach(function (point) {
        var month = point.date.slice(0, 7);
        if (seen[month]) return;
        seen[month] = true;
        var tickX = x(point.date);
        if (tickX - lastTickX < 68) return;
        lastTickX = tickX;
        var label = new Date(point.date + "T00:00:00Z").toLocaleString("en-AU", { month: "short", timeZone: "UTC" });
        monthLabels += '<text class="chart__tick" x="' + tickX.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + label + "</text>";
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
        '<path class="chart__line" pathLength="1" d="' + path + '"/>' +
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
            (mark.subject ? mark.subject + ", " : "") + (mark.name || ""),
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

  }

  // ── Calendar ───────────────────────────────────────────────────────────────

  function initCalendar() {
    var buttons = Array.prototype.slice.call(document.querySelectorAll(".cal__task"));
    var count = document.querySelector("[data-cal-count]");
    var lastOut = document.querySelector("[data-cal-last]");
    var loggedOut = document.querySelector("[data-cal-logged]");
    var nextOut = document.querySelector("[data-cal-next]");
    if (!buttons.length) return;

    function shortDate(date, empty) {
      if (!date) return empty;
      var parts = date.split("-");
      return new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2])).toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      });
    }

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
      if (loggedOut) loggedOut.textContent = logged + " of " + total;

      var nextDate = null;
      var lastDate = null;
      buttons.forEach(function (button) {
        var date = String(button.getAttribute("data-key") || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        if (button.getAttribute("aria-pressed") === "true") {
          if (!lastDate || date > lastDate) lastDate = date;
        } else if (!nextDate || date < nextDate) {
          nextDate = date;
        }
      });
      if (nextOut) nextOut.textContent = shortDate(nextDate, "None");
      if (lastOut) lastOut.textContent = shortDate(lastDate, "None yet");
      buttons.forEach(function (button) {
        var day = button.closest(".cal__day");
        if (day) day.classList.toggle("cal__day--logged", !day.querySelector('[aria-pressed="false"]'));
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

  // ── Leaderboard ────────────────────────────────────────────────────────────
  // The app's own board: a summary strip, a column head and rows of rank, avatar, name, grade and
  // average. The demo adds the one thing a marketing page can: a request you can send and accept in
  // place. Nothing but a username exists for a friend until they accept.

  function initBoard() {
    var card = document.querySelector("[data-board]");
    if (!card || !data.students) return;
    var list = card.querySelector("[data-board-list]");
    var status = card.querySelector("[data-board-status]");
    var summary = card.querySelector("[data-board-summary]");
    var form = card.querySelector("[data-board-form]");
    var input = card.querySelector("#board-handle");
    var note = card.querySelector("[data-board-note]");
    var select = card.querySelector("[data-board-subject]");
    var pendingBox = card.querySelector("[data-board-pending]");
    var pendingTitle = card.querySelector("[data-board-pending-title]");
    var acceptButton = card.querySelector("[data-board-accept]");

    var labels = {
      english: "English",
      maths: "Mathematics",
      science: "Science",
      history: "History",
      geography: "Geography",
    };
    var you = null;
    var accepted = [];
    var candidates = [];
    data.students.forEach(function (student) {
      if (student.you) you = student;
      else if (student.accepted) accepted.push(student);
      else candidates.push(student);
    });
    if (!you || !list || !form) return;

    var pending = null;
    var subject = "all";

    function initials(name) {
      var parts = String(name || "").split(/[^A-Za-z0-9]+/).filter(Boolean);
      if (!parts.length) return "?";
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
      return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
    }

    function valueFor(student) {
      return subject === "all" ? student.overall : student.subjects[subject];
    }

    function members() {
      return [you].concat(accepted);
    }

    function ranked() {
      return members().sort(function (a, b) {
        var difference = valueFor(b) - valueFor(a);
        return difference !== 0 ? difference : a.name.localeCompare(b.name);
      });
    }

    function ordinal(value) {
      var rest = value % 100;
      if (rest >= 11 && rest <= 13) return value + "th";
      return value + (["th", "st", "nd", "rd"][value % 10] || "th");
    }

    function subjectLabel() {
      return subject === "all" ? "all subjects" : labels[subject];
    }

    function rowFor(student, rank) {
      var entry = document.createElement("li");
      entry.className = "leaderboard-entry" + (student.you ? " leaderboard-entry--you" : "");
      if (student.you) entry.setAttribute("aria-current", "true");

      var row = document.createElement("div");
      row.className = "leaderboard-entry-summary";

      var rankCell = document.createElement("div");
      rankCell.className = "lb-rank";
      if (rank <= 3) {
        var medal = document.createElement("span");
        medal.className = "lb-medal v2-only";
        medal.setAttribute("data-place", String(rank));
        medal.textContent = String(rank);
        rankCell.appendChild(medal);
      } else {
        var rankNumber = document.createElement("span");
        rankNumber.className = "lb-rank-v2 v2-only";
        rankNumber.textContent = String(rank);
        rankCell.appendChild(rankNumber);
      }

      var avatar = document.createElement("span");
      avatar.className = "lb-avatar v2-only";
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = initials(student.name);

      var info = document.createElement("div");
      info.className = "lb-info";
      var name = document.createElement("div");
      name.className = "lb-name";
      name.textContent = student.name;
      if (student.you) {
        name.appendChild(document.createTextNode(" "));
        var badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = "You";
        name.appendChild(badge);
      }
      var meta = document.createElement("div");
      meta.className = "lb-meta";
      var handle = document.createElement("span");
      handle.className = "lb-handle";
      handle.textContent = "@" + student.handle;
      meta.appendChild(handle);
      meta.appendChild(document.createTextNode(", " + Object.keys(student.subjects).length + " subjects"));
      info.appendChild(name);
      info.appendChild(meta);

      var gradeCell = document.createElement("span");
      gradeCell.className = "lb-grade v2-only";
      var grade = letterGrade(valueFor(student));
      if (grade) {
        var pill = document.createElement("span");
        pill.className = "v2-grade";
        pill.setAttribute("data-grade", grade.charAt(0));
        pill.textContent = grade;
        gradeCell.appendChild(pill);
      }

      var score = document.createElement("div");
      score.className = "lb-score";
      var average = document.createElement("div");
      average.className = "lb-average";
      average.textContent = valueFor(student).toFixed(1) + "%";
      score.appendChild(average);

      row.appendChild(rankCell);
      row.appendChild(avatar);
      row.appendChild(info);
      row.appendChild(gradeCell);
      row.appendChild(score);
      entry.appendChild(row);
      return entry;
    }

    function titleCase(text) {
      return text.charAt(0).toUpperCase() + text.slice(1);
    }

    // "4" with the app's quieter " people" beside it, the way the app's Sharing cell reads.
    function sharing(count) {
      var fragment = document.createDocumentFragment();
      fragment.appendChild(document.createTextNode(String(count)));
      var of = document.createElement("span");
      of.className = "lb-stat-of";
      of.textContent = count === 1 ? " person" : " people";
      fragment.appendChild(of);
      return fragment;
    }

    function stat(label, valueNode, subText) {
      var cell = document.createElement("div");
      cell.className = "lb-stat";
      var labelNode = document.createElement("div");
      labelNode.className = "lb-stat-label";
      labelNode.textContent = label;
      var value = document.createElement("div");
      value.className = "lb-stat-value";
      if (typeof valueNode === "string") value.textContent = valueNode;
      else value.appendChild(valueNode);
      var sub = document.createElement("div");
      sub.className = "lb-stat-sub";
      sub.textContent = subText;
      cell.appendChild(labelNode);
      cell.appendChild(value);
      cell.appendChild(sub);
      return cell;
    }

    function renderSummary(order) {
      if (!summary) return;
      var place = order.indexOf(you) + 1;
      var top = order[0];
      var mine = valueFor(you);
      var grade = letterGrade(mine);
      var gap = top ? valueFor(top) - mine : 0;
      var mineValue = document.createDocumentFragment();
      mineValue.appendChild(document.createTextNode(mine.toFixed(1) + "% "));
      if (grade) {
        var pill = document.createElement("span");
        pill.className = "v2-grade";
        pill.setAttribute("data-grade", grade.charAt(0));
        pill.textContent = grade;
        mineValue.appendChild(pill);
      }

      summary.textContent = "";
      summary.appendChild(
        stat("Your rank", "#" + place + " of " + order.length, place === 1 ? "Top of the board" : gap.toFixed(1) + "% behind #1")
      );
      summary.appendChild(stat("Your average", mineValue, "Over " + Object.keys(you.subjects).length + " subjects"));
      summary.appendChild(stat("Top average", top ? valueFor(top).toFixed(1) + "%" : "—", top ? top.name : ""));
      summary.appendChild(stat("Sharing", sharing(order.length), titleCase(subjectLabel())));
      summary.hidden = false;
    }

    var positions = new Map();
    function render(options) {
      options = options || {};
      var previous = new Map();
      if (positions.size) list.classList.add("sorted");
      if (!reduced.matches && list.animate) {
        positions.forEach(function (entry, student) {
          previous.set(student, entry.getBoundingClientRect().top - list.getBoundingClientRect().top);
        });
      }
      list.textContent = "";
      var order = ranked();
      var place = order.indexOf(you) + 1;
      order.forEach(function (student, index) {
        var entry = rowFor(student, index + 1);
        positions.set(student, entry);
        if (options.focusHandle && student.handle === options.focusHandle) {
          entry.tabIndex = -1;
          entry.classList.add("is-new");
          window.setTimeout(function () {
            entry.classList.remove("is-new");
          }, 1800);
          list.appendChild(entry);
          entry.focus();
          return;
        }
        list.appendChild(entry);
      });
      renderSummary(order);
      if (previous.size) {
        var top = list.getBoundingClientRect().top;
        previous.forEach(function (before, student) {
          var entry = positions.get(student);
          var distance = before - (entry.getBoundingClientRect().top - top);
          if (distance) entry.animate([{ transform: "translateY(" + distance + "px)" }, { transform: "none" }],
            { duration: 480, easing: "cubic-bezier(.2, .8, .2, 1)" });
        });
      }
      status.textContent =
        (options.message ? options.message + " " : "") +
        "Ranked on " + subjectLabel() + ". You are " + ordinal(place) + " of " + order.length + ".";
    }

    function handleList() {
      var handles = candidates.map(function (student) {
        return "@" + student.handle;
      });
      if (!handles.length) return "";
      if (handles.length === 1) return handles[0];
      return handles.slice(0, -1).join(", ") + " or " + handles[handles.length - 1];
    }

    var defaultNote = "Usernames in this demo: " + handleList() + ".";

    function handleFrom(raw) {
      return String(raw || "").trim().replace(/^@+/, "").toLowerCase();
    }

    function onBoard(handle) {
      return members().some(function (student) {
        return student.handle === handle;
      });
    }

    if (select) {
      select.addEventListener("change", function () {
        subject = select.value || "all";
        render();
      });
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var handle = handleFrom(input.value);
      if (!handle) {
        note.textContent = "Type the username first.";
        input.focus();
        return;
      }
      if (pending && pending.handle === handle) {
        note.textContent = "@" + handle + " has your request. Accept it to see what changes.";
        return;
      }
      if (onBoard(handle)) {
        note.textContent = "@" + handle + " is already on your board.";
        return;
      }
      var candidate = null;
      candidates.forEach(function (student) {
        if (student.handle === handle) candidate = student;
      });
      if (!candidate) {
        note.textContent = "No account @" + handle + " in this demo. " + defaultNote;
        return;
      }
      pending = candidate;
      input.value = "";
      note.textContent = "They accept, then you both appear. Until then, nothing of theirs is on this list.";
      pendingTitle.textContent = "Waiting on @" + handle;
      acceptButton.textContent = "Accept as @" + handle;
      pendingBox.hidden = false;
      status.textContent = "Request sent to @" + handle + ". Your board has not changed.";
      acceptButton.focus();
    });

    acceptButton.addEventListener("click", function () {
      if (!pending) return;
      var student = pending;
      pending = null;
      accepted.push(student);
      pendingBox.hidden = true;
      note.textContent = defaultNote;
      render({ focusHandle: student.handle, message: student.name + " accepted." });
    });

    render();
    form.hidden = false;
  }

  initTrace();
  initTimetable();
  initBoard();
  initChart();
  initCalendar();
  initWeek();
})();
