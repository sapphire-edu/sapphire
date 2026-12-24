(() => {
  const get = id => document.getElementById(id);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function move(node, frames, duration, delay = 0) {
    if (!reduced.matches && node?.animate) {
      node.animate(frames, {duration, delay, easing: "cubic-bezier(.3,0,.2,1)", fill: "backwards"});
    }
  }

  // Follow the student's week as each example reaches the reading position.
  const scene = document.querySelector(".scene");
  const days = [...scene.querySelectorAll("article")];
  let scheduled = false;
  function updateTimeline() {
    scheduled = false;
    const box = scene.getBoundingClientRect();
    const at = innerHeight * .64;
    const progress = Math.min(1, Math.max(0, (at - box.top) / box.height));
    const reached = days.map(day => day.querySelector("time").getBoundingClientRect().top < at);
    scene.style.setProperty("--read", progress);
    days.forEach((day, i) => day.classList.toggle("reached", reached[i]));
  }
  function scheduleTimeline() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(updateTimeline);
  }
  window.addEventListener("scroll", scheduleTimeline, {passive: true});
  window.addEventListener("resize", scheduleTimeline);
  const maths = [
    ["Term 1", "Number", 72], ["Term 2", "Algebra", 79],
    ["Term 3", "Probability", 75], ["Term 4", "Trigonometry", 88]
  ];
  const mathsAverage = maths.reduce((sum, [, , score]) => sum + score, 0) / maths.length;
  const coordinates = maths.map(([, , score], i) => [95 + 270 * i, 232 - (score - 68) * 8]);
  // Use the slopes of neighbouring results, flattening only at local extrema.
  // This preserves the measured scores and never invents a peak between exams.
  function curve(points) {
    const slopes = points.slice(1).map(([x,y],i) => (y-points[i][1])/(x-points[i][0]));
    const tangent = points.map((_,i) => {
      if (i === 0) return slopes[0];
      if (i === slopes.length) return slopes.at(-1);
      const a = slopes[i-1], b = slopes[i];
      return a*b > 0 ? 2*a*b/(a+b) : 0;
    });
    return points.slice(1).reduce((path,[x,y],i) => {
      const [px,py] = points[i];
      const dx = (x-px)/3;
      return `${path} C${px+dx} ${py+dx*tangent[i]} ${x-dx} ${y-dx*tangent[i+1]} ${x} ${y}`;
    }, `M${points[0]}`);
  }
  const line = curve([[0,214], ...coordinates, [1000,57]]);
  get("line").setAttribute("d", line);
  get("area").setAttribute("d", `${line} V300 H0 Z`);
  function selectResult(index) {
    [...get("results").children].forEach((item, i) => {
      item.setAttribute("aria-pressed", String(index === i));
    });
  }
  maths.forEach(([date, task, score], index) => {
    const [x, y] = coordinates[index];
    const button = document.createElement("button");
    button.style.left = `${x / 10}%`;
    button.style.setProperty("--x", x);
    button.style.top = `${y / 3}%`;
    button.innerHTML = `<strong>${score}%</strong><span>${date}<em style="font-style:normal"> · ${task}</em></span>`;
    button.setAttribute("aria-label",`${date} maths exam, ${task}: ${score}%`);
    button.onfocus = button.onpointerenter = button.onclick = () => selectResult(index);
    get("results").append(button);
  });
  selectResult(maths.length - 1);

  const colours = {
    Maths: "#42b3ff", English: "#b49aff", Science: "#4fd4ad",
    History: "#ff9874", Geography: "#d8c661", Music: "#f080bd"
  };
  const timetable = {
    A: [["English", "B12 · Ms Li"], ["Science", "Lab 3 · Mr Singh"], ["History", "A08 · Ms Jones"]],
    B: [["Maths", "A14 · Ms Ward"], ["History", "A08 · Ms Jones"], ["English", "B12 · Ms Li"]]
  };
  let rotation = "A";
  function showMonday() {
    get("rotation").firstChild.textContent = `Week ${rotation} `;
    get("lessons").innerHTML = timetable[rotation].map(([name, room], i) =>
      `<li style="--tone:${colours[name]}"><time>${["8:55","9:55","11:20"][i]}</time><b>${name}<small>${room}</small></b></li>`
    ).join("");
  }
  get("rotation").onclick = () => {
    rotation = rotation === "A" ? "B" : "A";
    showMonday();
    move(get("lessons"), {clipPath:["inset(0 100% 0 0)", "inset(0)"]}, 300);
  };
  showMonday();

  // Keep the walkthrough and leaderboard in sync.
  const results = [
    { subject: "English", average: 0, target: 85 },
    { subject: "Maths", average: mathsAverage, target: 80 },
    { subject: "Science", average: 89, target: 85 }
  ];
  const sharing = [true, true, true, true];
  const filter = get("subject");
  const summary = filter.querySelector("summary");
  const choicesBySubject = [...filter.querySelectorAll("input")];
  choicesBySubject.forEach(input => {
    if (colours[input.value]) input.parentElement.style.setProperty("--tone", colours[input.value]);
  });
  const subjectIndex = () => choicesBySubject.findIndex(input => input.checked);
  const classmates = [
    { name: "Sam Lee", handle: "samlee", scores: [86,75.5,87] },
    { name: "Charlie Hall", handle: "charlieh", scores: [81.5,91,84] },
    { name: "Mia Patel", handle: "miap", scores: [78,86,79] }
  ];
  function grade(value) {
    const labels = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D"];
    return labels.find((_, i) => value >= 95 - i * 5) || "E";
  }
  function rank() {
    const i = subjectIndex();
    summary.querySelector("span").textContent = choicesBySubject[i].value;
    summary.style.color = colours[choicesBySubject[i].value] || "";
    const board = get("ranking");
    const before = new Map([...board.children].map(row => [row.dataset.handle,row.offsetTop]));
    const students = [...classmates];
    get("share").checked = sharing[i];
    if (sharing[i]) students.push({name: "Jordan Kim", handle: "jordank", scores: results.map(row => row.average), you: true});
    const order = students.map(student => {
      const scores = student.scores;
      const value = i ? scores[i-1] : scores.reduce((sum,score) => sum + score, 0) / scores.length;
      return {...student, score: Number(value.toFixed(1))};
    }).sort((a,b) => b.score - a.score);
    const me = order.find(row => row.you);
    const place = score => order.findIndex(row => row.score === score) + 1;
    get("stats").innerHTML = [
      ["Your rank", me ? `#${place(me.score)} <small>of ${order.length}</small>` : "—"],
      ["Your average", me ? `${me.score.toFixed(1)}%` : "—"],
      ["Top average", `${order[0].score.toFixed(1)}%`],
      ["Sharing", `${order.length} <small>people</small>`]
    ].map(([label,value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("");
    board.innerHTML = order.map(({name, handle, score, you}) => {
      const position = place(score);
      const badge = position > 3 ? position : `<i class="lucide ${position === 1 ? "crown" : "medal"}" aria-hidden="true"></i>`;
      const initials = name.split(" ").map(word => word[0]).join("");
      const letter = grade(score);
      return `<li data-handle="${handle}" data-place="${position}" class="${you ? "you" : ""}">
        <span class="place" aria-label="Rank ${position}">${badge}</span>
        <span class="student"><span class="avatar" aria-hidden="true">${initials}</span>
          <span>${name}${you ? " <em>You</em>" : ""}<small>@${handle}</small></span>
        </span>
        <b class="grade" data-grade="${letter[0]}">${letter}</b>
        <b class="score">${score.toFixed(1)}%</b>
      </li>`;
    }).join("");
    // Animate from the old rank to the new one, even when a row leaves the board.
    for (const row of board.children) {
      const previous = before.get(row.dataset.handle);
      if (previous === undefined) continue;
      const distance = previous - row.offsetTop;
      if (distance) {
        move(row, {transform: [`translateY(${distance}px)`, "translateY(0)"]}, 480);
      }
    }
  }
  filter.onchange = rank;
  function closeFilter() {
    filter.open = false;
    summary.focus({preventScroll:true});
  }
  filter.querySelector("fieldset").onclick = event => {
    if (event.target.matches("input")) closeFilter();
  };
  filter.onkeydown = event => {
    if (event.key === "Escape" || (event.key === "Enter" && event.target.matches("input"))) {
      event.preventDefault();
      closeFilter();
    }
    if (event.key === "ArrowDown" && event.target === summary) {
      event.preventDefault();
      filter.open = true;
      choicesBySubject[subjectIndex()].focus();
    }
  };
  document.addEventListener("pointerdown", event => {
    if (!filter.contains(event.target)) filter.open = false;
  });
  filter.addEventListener("focusout",event => {
    if (event.relatedTarget && !filter.contains(event.relatedTarget)) filter.open = false;
  });
  get("share").onchange = () => {
    sharing[subjectIndex()] = get("share").checked;
    rank();
  };

  const choices = document.querySelectorAll(".choices button");
  choices.forEach(button => button.onclick = () => {
    results[0].target = parseInt(button.textContent, 10);
    choices.forEach(item => item.setAttribute("aria-pressed", String(item === button)));
    update();
  });

  function update() {
    const mark = get("mark").valueAsNumber;
    const average = 100 * ((16 / 20) * 20 + (mark / 25) * 30) / 50;
    results[0].average = average;
    get("mark").style.setProperty("--fill", `${mark * 4}%`);
    get("mark").setAttribute("aria-valuetext", `${mark} out of 25`);
    get("english").textContent = `${average.toFixed(1)}%`;
    get("points").textContent = `${mark} / 25`;
    get("targets").innerHTML = results.map(row =>
      `<div style="--tone:${colours[row.subject]}">${row.subject}<span>${row.average.toFixed(1)}% / ${row.target}% goal</span>
        <i style="--value:${row.average}%;--target:${row.target}%"></i></div>`
    ).join("");
    const required = +(2 * results[0].target - average).toFixed(1);
    get("need").textContent = required + "%";
    get("need").parentElement.style.setProperty("--need", `${Math.min(100, required)}%`);
    get("exam-label").textContent = required > 100 ? "Beyond the available marks" : "Needed on the final";
    get("exam-note").textContent = required > 100
      ? `A perfect exam score would take your average to ${(50 + average/2).toFixed(1)}%.`
      : `Your exam counts for 50%. You’re averaging ${average.toFixed(1)}% so far.`;
    rank();
  }

  function analytics() {
    const terms = maths.map(([term]) => term);
    const last = terms.length - 1;
    const series = [
      ["Maths", colours.Maths, maths.map(([, , score]) => score)],
      ["English", colours.English, [86,83,84,76]],
      ["Science", colours.Science, [64,81,85,83]]
    ];
    get("axis").innerHTML = [100,90,80,70,60].map(n => `<span>${n}%</span>`).join("");
    get("months").innerHTML = terms.map(m => `<span>${m}</span>`).join("");
    const graph = get("series").querySelector("svg");
    const slider = get("month");
    const cursor = get("cursor");
    let focus = -1;
    const y = value => (100 - value) / 40;
    function inspect(index) {
      slider.value = index;
      cursor.style.left = `${index / last * 100}%`;
      slider.setAttribute("aria-valuetext", `${terms[index]}, ` +
        series.map(([name,, values]) => `${name} ${values[index]}%`).join(", "));
      series.forEach(([, , values], i) => {
        const score = values[index];
        cursor.children[i].style.top = `${100*y(score)}%`;
        const button = get("legend").children[i];
        button.querySelector("b").textContent = `${score}%`;
        const change = score - values[0];
        button.querySelector("small").textContent = index ? `${change > 0 ? "+" : ""}${change} pts vs T1` : "First exam";
      });
      get("months").querySelectorAll("span").forEach((item,i) => item.classList.toggle("active", i === index));
    }
    function highlight(index) {
      focus = index;
      get("compare").setAttribute("aria-pressed", String(focus === -1));
      series.forEach((_,i) => {
        const dim = i !== focus && focus !== -1;
        graph.children[i].classList.toggle("dim",dim);
        cursor.children[i].classList.toggle("dim",dim);
        get("legend").children[i].setAttribute("aria-pressed",String(i === focus));
      });
    }
    series.forEach(([name,color,values],i) => {
      const pts = values.map(v => y(v)*260);
      const d = curve(pts.map((py,j) => [j*300,py]));
      graph.insertAdjacentHTML("beforeend",`<g stroke="${color}"><path d="${d}" vector-effect="non-scaling-stroke"/>
        ${pts.map((py,j)=>`<path d="M${j*300} ${py}h.01" stroke-width="7" vector-effect="non-scaling-stroke"/>`).join("")}</g>`);
      cursor.insertAdjacentHTML("beforeend",`<i style="color:${color}"></i>`);
      const button = document.createElement("button");
      button.style.setProperty("--key", color);
      button.innerHTML = `${name}<b></b><small></small>`;
      button.onclick = () => highlight(focus === i ? -1 : i);
      get("legend").append(button);
    });
    get("compare").onclick = () => highlight(-1);
    slider.oninput = () => inspect(slider.valueAsNumber);
    slider.onpointermove = event => {
      if (event.pointerType === "mouse" && !event.buttons) {
        inspect(Math.max(0,Math.min(last,Math.round(last*event.offsetX / slider.clientWidth))));
      }
    };
    highlight(-1);
    inspect(last);
  }

  function dailyView() {
    const day = new Date();
    const offset = (day.getDay()+6)%7;
    const weekend = offset >= 5;
    if (weekend) day.setDate(day.getDate()+7-offset);
    const week = Math.floor((Date.UTC(day.getFullYear(),day.getMonth(),day.getDate())-Date.UTC(2026,1,2))/604800000);
    const date = day.toLocaleDateString("en-AU",{weekday:"long",day:"numeric",month:"long"});
    get("date").textContent = weekend ? `Next school day · ${date}` : date;
    get("week-letter").textContent = `Week ${week % 2 ? "B" : "A"}`;
    const courses = [
      ["English","B12","Ms Li","book"],["Science","Lab 3","Mr Singh","flask"],
      ["History","A08","Ms Jones","history"],["Maths","A14","Ms Ward","calc"],
      ["Geography","C02","Mr Ali","pin"],["Music","D03","Ms Chen","music"]
    ];
    const slots = [[535,595],[595,655],[680,740],[740,800],[840,880],[880,915]];
    const format = (t, clock = false) => {
      const hour = Math.floor(t/60);
      return `${clock ? hour%12 || 12 : hour}:${String(t%60).padStart(2,"0")}`;
    };
    const lessons = slots.map((_,i) => courses[(i + day.getDay()-1 + (week%2 ? 3 : 0)) % courses.length]);
    const list = get("classes");
    list.innerHTML = lessons.map(([name,room,teacher,icon], i) =>
      `<li style="--tone:${colours[name]}"><button type="button">
       <small><span>${i+1}</span>${format(slots[i][0])} – ${format(slots[i][1])}</small>
       <b><i class="lucide ${icon}" aria-hidden="true"></i>${name}</b>
       <span>${room} · ${teacher}</span></button></li>`).join("");
    const slider = get("minute");
    const track = document.querySelector(".track");
    // Each period spans its own card, regardless of lesson duration.
    // On smaller screens the six segments stay in timetable reading order.
    let segments;
    function layoutTrack() {
      const width = track.getBoundingClientRect().width;
      if (!width) return;
      const gap = parseFloat(getComputedStyle(list).columnGap);
      const stride = (width + gap) / slots.length;
      segments = slots.map(([start,end],i) => ({
        start, end, left: i*stride, right: (i+1)*stride-gap
      }));
      // Match timetable.js buildCardAlignedBlendGradient for equal-width cards.
      // Centre each blend in the gutter between the corresponding cards.
      const pad = Math.min(width * .022, stride * .28);
      const stops = segments.map(({left,right},i) => {
        const start = i === 0 ? 0 : left - gap/2 + pad;
        const end = i === segments.length-1 ? width : right + gap/2 - pad;
        return `${colours[lessons[i][0]]} ${start}px ${end}px`;
      });
      track.style.setProperty("--palette",`linear-gradient(to right, ${stops.join(",")})`);
      showTime();
    }
    function position(t) {
      const i = segments.findLastIndex(s => t >= s.start);
      const {start,end,left,right} = segments[i];
      if (t <= end) return left + (right-left)*(t-start)/(end-start);
      const next = segments[i+1];
      return right + (next.left-right)*(t-end)/(next.start-end);
    }
    // Invert the same geometry for dragging. Keyboard steps remain one minute.
    function scrub(event) {
      const bounds = track.getBoundingClientRect();
      const x = Math.max(0, Math.min(bounds.width,event.clientX-bounds.left));
      const i = segments.findLastIndex(s => x >= s.left);
      const {start,end,left,right} = segments[i];
      const next = segments[i+1];
      const minute = x <= right || !next
        ? start + (end-start)*(x-left)/(right-left)
        : end + (next.start-end)*(x-right)/(next.left-right);
      slider.value = Math.round(minute);
      showTime();
    }
    track.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      slider.focus({preventScroll:true});
      track.setPointerCapture(event.pointerId);
      track.classList.add("dragging");
      scrub(event);
    };
    track.onpointermove = event => {
      if (track.hasPointerCapture(event.pointerId)) scrub(event);
    };
    track.onlostpointercapture = () => track.classList.remove("dragging");
    list.querySelectorAll("button").forEach((button,i) => {
      button.onclick = () => {
        slider.value = slots[i][0];
        showTime();
      };
    });
    function showTime() {
      const t = slider.valueAsNumber;
      track.style.setProperty("--fill", `${position(t)}px`);
      const time = `${format(t,true)} ${t<720 ? "am" : "pm"}`;
      get("hour").textContent = time;
      slider.setAttribute("aria-valuetext", time);
      const current = slots.findIndex(([from,to]) => t>=from && t<to);
      const next = slots.findIndex(([from]) => t<from);
      [...list.children].forEach((card,i) => {
        card.classList.toggle("current",i===current);
        card.classList.toggle("past",slots[i][1]<=t);
        card.firstElementChild.setAttribute("aria-pressed",String(i === current));
      });
      const active = current < 0 ? "var(--muted)" : colours[lessons[current][0]];
      track.style.setProperty("--tone",active);
      get("day-status").style.color = active;
      get("day-status").textContent = current !== -1
        ? `${lessons[current][0]} · ${t-slots[current][0]} min in · ${slots[current][1] - t} min left`
        : next === -1 ? "School’s finished for today" :
          `${next === 2 ? "Recess" : "Lunch"} · ${lessons[next][0]} in ${slots[next][0]-t} min`;
    }
    slider.oninput = showTime;
    layoutTrack();
    new ResizeObserver(layoutTrack).observe(track);
  }

  function syncDemo() {
    const send = get("send");
    send.onclick = () => {
      const light = get("devices").classList.toggle("light-mode");
      send.querySelector("span").textContent = light ? "Preview dark mode" : "Preview light mode";
    };
  }

  get("mark").oninput = update;
  update();
  analytics();
  dailyView();
  syncDemo();
  updateTimeline();
  document.fonts.ready.then(updateTimeline);
})();
