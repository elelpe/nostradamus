// Nostradamus – Beispiel-Weissagungen für den Fall, dass die KI nicht erreichbar ist.
// Bewusst allgemein gehalten, damit sie in jeder Runde passen. Sie werden als Beispiele gekennzeichnet.
const Demo = (() => {
  const LIST = [
    ["pol-boerse", 55, "Der DAX schließt am letzten Handelstag dieser Runde höher als am ersten.", "The DAX closes higher on the last trading day of this round than on the first.",
      "Über längere Zeiträume steigen Aktienindizes etwas häufiger, als sie fallen.", "Over longer periods stock indices rise slightly more often than they fall."],
    ["pol-konjunktur", 15, "Die EZB ändert in dieser Runde ihren Leitzins.", "The ECB changes its key interest rate during this round.",
      "Zinsänderungen fallen nur auf wenige Sitzungen im Jahr.", "Rate changes happen at only a few meetings per year."],
    ["pol-de", 30, "Eine neue Sonntagsfrage sieht die stärkste Partei bei mehr als 30 Prozent.", "A new national poll in Germany puts the strongest party above 30 percent.",
      "Die stärkste Partei lag zuletzt meist knapp unter dieser Marke.", "The strongest party has mostly been just below that mark."],
    ["sp-fussball", 70, "Der FC Bayern München gewinnt sein nächstes Pflichtspiel.", "FC Bayern Munich win their next competitive match.",
      "Bayern gewinnt gut zwei Drittel seiner Pflichtspiele.", "Bayern win a good two thirds of their competitive matches."],
    ["sp-tennis", 20, "Ein ungesetzter Spieler gewinnt das nächste ATP-Turnier.", "An unseeded player wins the next ATP tournament.",
      "Turniersiege gehen überwiegend an gesetzte Spieler.", "Titles mostly go to seeded players."],
    ["sp-motor", 35, "Der Führende der Fahrerwertung gewinnt das nächste Formel-1-Rennen.", "The championship leader wins the next Formula 1 race.",
      "Auch der WM-Führende gewinnt nur etwa jedes dritte Rennen.", "Even the championship leader wins only about one race in three."],
    ["te-ki", 40, "Ein großer KI-Anbieter stellt in dieser Runde ein neues Spitzenmodell vor.", "A major AI company releases a new flagship model during this round.",
      "Neue Modelle erscheinen häufig, aber selten auf Ansage.", "New models appear often, but rarely on schedule."],
    ["te-raumfahrt", 25, "Der nächste angekündigte Starship-Testflug startet in dieser Runde.", "The next announced Starship test flight lifts off during this round.",
      "Starttermine großer Raketen verschieben sich oft.", "Launch dates of large rockets slip often."],
    ["te-geraete", 20, "Apple kündigt in dieser Runde ein neues Gerät an.", "Apple announces a new device during this round.",
      "Apple bündelt Ankündigungen auf wenige Termine im Jahr.", "Apple concentrates announcements on a few dates per year."],
    ["ku-film", 50, "Der Spitzenreiter der deutschen Kinocharts bleibt eine weitere Woche auf Platz 1.", "The film at the top of the German box office stays at number one for another week.",
      "Ob ein Film die Spitze hält, hängt stark von den Neustarts ab.", "Whether a film holds the top spot depends heavily on new releases."],
    ["ku-musik", 65, "Ein neu erschienenes Album steigt auf Platz 1 der deutschen Albumcharts ein.", "A newly released album enters the German album charts at number one.",
      "Die Spitze der Albumcharts wechselt in den meisten Wochen.", "The top of the album charts changes in most weeks."],
    ["ku-preise", 60, "Bei der nächsten großen Preisverleihung gewinnt der Favorit der Buchmacher den Hauptpreis.", "At the next major awards ceremony the bookmakers' favourite wins the top prize.",
      "Favoriten setzen sich bei großen Preisen meist, aber nicht immer durch.", "Favourites usually, but not always, win major awards."],
  ];
  function events(period, lang) {
    const en = lang === "en";
    return LIST.map(([sub, prob, sDe, sEn, rDe, rEn], i) => ({
      id: `${period.id}|demo|${i + 1}`, sub, cat: Core.categoryOf(sub), mode: period.mode, roundId: period.id, lang,
      statement: en ? sEn : sDe, deadline: period.lastEventDay, prob, rationale: en ? rEn : rDe,
      criterion: "", search: "", sourceTitle: "", sourceUrl: "", sourceName: "", demo: true,
    }));
  }
  return { events };
})();
