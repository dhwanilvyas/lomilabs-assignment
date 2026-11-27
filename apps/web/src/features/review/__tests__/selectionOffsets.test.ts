import { describe, expect, it } from "vitest";
import { offsetsFromSelection, selectionToOffsets } from "../selectionOffsets";

describe("selectionToOffsets", () => {
  it("adds the in-run offset to the run's start", () => {
    expect(selectionToOffsets({ s: 100, offset: 15 }, { s: 100, offset: 21 })).toEqual({ start: 115, end: 121 });
  });

  it("orders a backwards selection across runs", () => {
    expect(selectionToOffsets({ s: 140, offset: 3 }, { s: 100, offset: 15 })).toEqual({ start: 115, end: 143 });
  });
});

describe("offsetsFromSelection", () => {
  it("maps a DOM selection over text runs to parsed-text offsets", () => {
    document.body.innerHTML = `<div id="layer"><span data-s="0">Payment Terms: Net 60</span><span data-s="22">Total: $5.00</span></div>`;
    const layer = document.getElementById("layer")!;
    const [first, second] = Array.from(layer.querySelectorAll("span"));
    const range = document.createRange();
    range.setStart(first!.firstChild!, 15);
    range.setEnd(second!.firstChild!, 5);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    expect(offsetsFromSelection(sel, layer)).toMatchObject({ start: 15, end: 27 });
  });

  it("ignores selections outside the layer or collapsed ones", () => {
    document.body.innerHTML = `<p id="x">outside</p><div id="layer"><span data-s="0">abc</span></div>`;
    const layer = document.getElementById("layer")!;
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("x")!);
    sel.removeAllRanges();
    sel.addRange(range);
    expect(offsetsFromSelection(sel, layer)).toBeNull();
    sel.collapse(layer.querySelector("span")!.firstChild!, 1);
    expect(offsetsFromSelection(sel, layer)).toBeNull();
  });
});
