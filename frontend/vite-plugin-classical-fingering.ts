import type { Plugin } from "vite";

/**
 * Patches @coderline/alphatab's ScoreBarRenderer and FingeringGroupGlyph so that
 * classical guitar fingerings match published sheet music engraving:
 *  - Left-hand fingerings (1, 2, 3, 4) stay directly to the left of each notehead.
 *  - Right-hand fingerings (i, m, a, c) render centered directly above the beam/stem tip
 *    (stacked cleanly top-to-bottom for chords), and thumb (p) renders directly below
 *    the bass note/stem tip — never jammed horizontally next to left-hand numbers and
 *    never floating high above volta brackets in the text band.
 */
export function classicalGuitarFingeringPlugin(): Plugin {
    const helperMethods = `
	_collectRightHandFingers() {
		const settings = this.settings;
		if (settings.notation.fingeringMode !== FingeringMode.ScoreDefault) return [];
		if (settings.notation.elements.get(NotationElement.EffectFingering) === false) return [];
		if (settings.notation.showRightHandFingering === false) return [];
		if (GeneralMidi.isPiano(this.bar.staff.track.playbackInfo.program)) return [];
		if (this.bar.isEmpty) return [];

		const items = [];
		const pad = 5;
		const stackGap = 2;

		for (const voice of this.bar.voices) {
			if (voice.isEmpty) continue;
			for (const beat of voice.beats) {
				if (beat.isRest) continue;
				const aboveNotes = [];
				const belowNotes = [];
				for (const note of beat.notes) {
					if (!note.isVisible) continue;
					if (note.rightHandFinger === Fingers.Unknown || note.rightHandFinger === Fingers.NoOrDead) continue;
					if (note.rightHandFinger === Fingers.Thumb) {
						belowNotes.push(note);
					} else {
						aboveNotes.push(note);
					}
				}
				if (aboveNotes.length === 0 && belowNotes.length === 0) continue;

				const beatX = this.getBeatX(beat, BeatXPosition.MiddleNotes);
				const stemX = this.getBeatX(beat, BeatXPosition.Stem);
				const h = this.helpers.getBeamingHelperForBeat(beat);
				const dir = h ? this.getBeamDirection(h) : (voice.index === 0 ? BeamDirection.Up : BeamDirection.Down);
				const isBeamed = Boolean(h && h.beats.length > 1 && this.shouldPaintBeamingHelper(h));
				if (isBeamed) {
					this.ensureBeamDrawingInfo(h, dir);
				}

				if (aboveNotes.length > 0) {
					// Sort low-to-high so higher pitch fingers stack on top (e.g. a over m over i)
					aboveNotes.sort((a, b) => a.realValue - b.realValue);
					let anchorTopY = this.voiceContainer.getHighestNoteY(beat, NoteYPosition.Top);
					if (isBeamed && dir === BeamDirection.Up) {
						const beamY = this.calculateBeamYWithDirection(h, stemX, BeamDirection.Up);
						anchorTopY = Math.min(anchorTopY, beamY);
					} else if (h && dir === BeamDirection.Up && this.shouldPaintFlag(beat)) {
						anchorTopY = Math.min(anchorTopY, this.getFlagTopY(beat, BeamDirection.Up));
					} else {
						anchorTopY = Math.min(anchorTopY, this.getLineY(0));
					}

					let cursorBottom = anchorTopY - pad;
					for (const note of aboveNotes) {
						const symbol = FingeringGroupGlyph.fingerToMusicFontSymbol(settings, beat, note.rightHandFinger, false);
						if (symbol === MusicFontSymbol.None) continue;
						const gTop = this.smuflMetrics.glyphTop.get(symbol) ?? 7;
						const gBot = this.smuflMetrics.glyphBottom.get(symbol) ?? 0;
						const y = cursorBottom - gBot;
						const topEdge = y - gTop;
						const color = ElementStyleHelper.noteColor(this.resources, NoteSubElement.StandardNotationEffects, note)
							|| (voice.index === 0 ? this.resources.mainGlyphColor : this.resources.secondaryGlyphColor);
						items.push({ x: beatX, y, symbol, color, topEdge, bottomEdge: cursorBottom });
						cursorBottom = topEdge - stackGap;
					}
				}

				if (belowNotes.length > 0) {
					belowNotes.sort((a, b) => b.realValue - a.realValue);
					let anchorBottomY = this.voiceContainer.getLowestNoteY(beat, NoteYPosition.Bottom);
					if (isBeamed && dir === BeamDirection.Down) {
						const beamY = this.calculateBeamYWithDirection(h, stemX, BeamDirection.Down);
						anchorBottomY = Math.max(anchorBottomY, beamY);
					} else if (h && dir === BeamDirection.Down && this.shouldPaintFlag(beat)) {
						anchorBottomY = Math.max(anchorBottomY, this.getFlagBottomY(beat, BeamDirection.Down));
					} else {
						anchorBottomY = Math.max(anchorBottomY, this.getLineY(this.heightLineCount - 1));
					}

					let cursorTop = anchorBottomY + pad;
					for (const note of belowNotes) {
						const symbol = FingeringGroupGlyph.fingerToMusicFontSymbol(settings, beat, note.rightHandFinger, false);
						if (symbol === MusicFontSymbol.None) continue;
						const gTop = this.smuflMetrics.glyphTop.get(symbol) ?? 7;
						const gBot = this.smuflMetrics.glyphBottom.get(symbol) ?? 0;
						const y = cursorTop + gTop;
						const bottomEdge = y + gBot;
						const color = ElementStyleHelper.noteColor(this.resources, NoteSubElement.StandardNotationEffects, note)
							|| (voice.index === 0 ? this.resources.mainGlyphColor : this.resources.secondaryGlyphColor);
						items.push({ x: beatX, y, symbol, color, topEdge: cursorTop, bottomEdge });
						cursorTop = bottomEdge + stackGap;
					}
				}
			}
		}
		return items;
	}
	_calculateRightHandFingerOverflows(rendererTop, rendererBottom) {
		const items = this._collectRightHandFingers();
		for (const item of items) {
			if (item.topEdge < rendererTop) {
				this.registerOverflowTop(Math.abs(item.topEdge - rendererTop));
			}
			if (item.bottomEdge > rendererBottom) {
				this.registerOverflowBottom(Math.abs(item.bottomEdge - rendererBottom));
			}
		}
	}
	paintContent(cx, cy, canvas) {
		super.paintContent(cx, cy, canvas);
		const items = this._collectRightHandFingers();
		if (items.length === 0) return;
		const prevColor = canvas.color;
		for (const item of items) {
			canvas.color = item.color;
			canvas.fillMusicFontSymbol(cx + this.x + item.x, cy + this.y + item.y, 1, item.symbol, true);
		}
		canvas.color = prevColor;
	}`;

    return {
        name: "classical-guitar-fingering",
        enforce: "pre",
        transform(code, id) {
            if (!id.includes("alphaTab.core")) return null;

            const preNoteTarget =
                `const symbolLeft = FingeringGroupGlyph.fingerToMusicFontSymbol(this.renderer.settings, note.beat, note.leftHandFinger, true);\n\t\tif (symbolLeft !== MusicFontSymbol.None) this._addFinger(note, symbolLeft);\n\t\tconst symbolRight = FingeringGroupGlyph.fingerToMusicFontSymbol(this.renderer.settings, note.beat, note.rightHandFinger, false);\n\t\tif (symbolRight !== MusicFontSymbol.None) this._addFinger(note, symbolRight);`;

            const overflowTarget =
                `calculateOverflows(rendererTop, rendererBottom) {\n\t\tsuper.calculateOverflows(rendererTop, rendererBottom);\n\t\tif (this.bar.isEmpty) return;\n\t\tthis.calculateBeamingOverflows(rendererTop, rendererBottom);\n\t}\n\tget flagsSubElement() {\n\t\treturn BeatSubElement.StandardNotationFlags;\n\t}`;

            const settingsPropTarget = `fingeringMode = 0;`;
            const serializerToJsonTarget = `o.set("fingeringmode", obj.fingeringMode);`;
            const serializerSetPropTarget =
                `case "fingeringmode":\n\t\t\t\tobj.fingeringMode = JsonHelper.parseEnum(v, FingeringMode);\n\t\t\t\treturn true;`;
            const effectBandShouldTarget = `return beat.notes[0].isFingering;`;
            const effectBandCreateTarget =
                `if (note.leftHandFinger !== Fingers.Unknown) {\n\t\t\tfinger = note.leftHandFinger;\n\t\t\tisLeft = true;\n\t\t} else if (note.rightHandFinger !== Fingers.Unknown) finger = note.rightHandFinger;`;

            const preNotesLeadTarget =
                `if (!fingering.isEmpty) {\n\t\t\tif (!this.isEmpty) this.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * (this.container.beat.graceType !== GraceType.None ? EngravingSettings.GraceScale : 1)));\n\t\t\tthis.addEffect(fingering);\n\t\t\tthis.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * (this.container.beat.graceType !== GraceType.None ? EngravingSettings.GraceScale : 1)));\n\t\t}\n\t\tif (!ghost.isEmpty) this.addEffect(ghost);\n\t\tif (!accidentals.isEmpty) {\n\t\t\tthis.accidentals = accidentals;\n\t\t\tif (!this.isEmpty) this.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * (this.container.beat.graceType !== GraceType.None ? EngravingSettings.GraceScale : 1)));\n\t\t\tthis.addNormal(accidentals);\n\t\t\tthis.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * (this.container.beat.graceType !== GraceType.None ? EngravingSettings.GraceScale : 1)));\n\t\t}`;

            const buildOnTimeTarget =
                `let springX = sortedSprings[0].preSpringWidth;\n\t\tfor (let i = 0; i < sortedSprings.length; i++) {\n\t\t\tpositions.set(sortedSprings[i].timePosition, springX);\n\t\t\tspringX += this._calculateWidth(force, sortedSprings[i].springConstant);\n\t\t}\n\t\treturn positions;`;

            if (!code.includes(preNoteTarget) || !code.includes(overflowTarget)) {
                return null;
            }

            let out = code.replace(
                preNoteTarget,
                `if (settings.notation.showLeftHandFingering !== false) {\n\t\t\tconst symbolLeft = FingeringGroupGlyph.fingerToMusicFontSymbol(this.renderer.settings, note.beat, note.leftHandFinger, true);\n\t\t\tif (symbolLeft !== MusicFontSymbol.None) this._addFinger(note, symbolLeft);\n\t\t}\n\t\tif (settings.notation.showRightHandFingering !== false && (settings.notation.fingeringMode === FingeringMode.ScoreForcePiano || GeneralMidi.isPiano(note.beat.voice.bar.staff.track.playbackInfo.program))) {\n\t\t\tconst symbolRight = FingeringGroupGlyph.fingerToMusicFontSymbol(this.renderer.settings, note.beat, note.rightHandFinger, false);\n\t\t\tif (symbolRight !== MusicFontSymbol.None) this._addFinger(note, symbolRight);\n\t\t}`,
            );

            out = out.replace(
                overflowTarget,
                `calculateOverflows(rendererTop, rendererBottom) {\n\t\tsuper.calculateOverflows(rendererTop, rendererBottom);\n\t\tif (this.bar.isEmpty) return;\n\t\tthis.calculateBeamingOverflows(rendererTop, rendererBottom);\n\t\tthis._calculateRightHandFingerOverflows(rendererTop, rendererBottom);\n\t}${helperMethods}\n\tget flagsSubElement() {\n\t\treturn BeatSubElement.StandardNotationFlags;\n\t}`,
            );

            if (out.includes(settingsPropTarget)) {
                out = out.replace(
                    settingsPropTarget,
                    `fingeringMode = 0;\n\tshowLeftHandFingering = true;\n\tshowRightHandFingering = true;`,
                );
            }
            if (out.includes(serializerToJsonTarget)) {
                out = out.replace(
                    serializerToJsonTarget,
                    `o.set("fingeringmode", obj.fingeringMode);\n\t\to.set("showlefthandfingering", obj.showLeftHandFingering);\n\t\to.set("showrighthandfingering", obj.showRightHandFingering);`,
                );
            }
            if (out.includes(serializerSetPropTarget)) {
                out = out.replace(
                    serializerSetPropTarget,
                    `case "fingeringmode":\n\t\t\t\tobj.fingeringMode = JsonHelper.parseEnum(v, FingeringMode);\n\t\t\t\treturn true;\n\t\t\tcase "showlefthandfingering":\n\t\t\t\tobj.showLeftHandFingering = Boolean(v);\n\t\t\t\treturn true;\n\t\t\tcase "showrighthandfingering":\n\t\t\t\tobj.showRightHandFingering = Boolean(v);\n\t\t\t\treturn true;`,
                );
            }
            if (out.includes(effectBandShouldTarget)) {
                out = out.replace(
                    effectBandShouldTarget,
                    `const n0 = beat.notes[0];\n\t\tconst hasL = settings.notation.showLeftHandFingering !== false && n0.leftHandFinger !== Fingers.Unknown;\n\t\tconst hasR = settings.notation.showRightHandFingering !== false && n0.rightHandFinger !== Fingers.Unknown;\n\t\treturn hasL || hasR;`,
                );
            }
            if (out.includes(effectBandCreateTarget)) {
                out = out.replace(
                    effectBandCreateTarget,
                    `if (renderer.settings.notation.showLeftHandFingering !== false && note.leftHandFinger !== Fingers.Unknown) {\n\t\t\tfinger = note.leftHandFinger;\n\t\t\tisLeft = true;\n\t\t} else if (renderer.settings.notation.showRightHandFingering !== false && note.rightHandFinger !== Fingers.Unknown) finger = note.rightHandFinger;`,
                );
            }
            if (out.includes(preNotesLeadTarget)) {
                out = out.replace(
                    preNotesLeadTarget,
                    `const _preScale = this.container.beat.graceType !== GraceType.None ? EngravingSettings.GraceScale : 1;\n\t\tif (!fingering.isEmpty) {\n\t\t\tthis.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * (this.isEmpty ? 0.85 : 1) * _preScale));\n\t\t\tthis.addEffect(fingering);\n\t\t\tthis.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * _preScale));\n\t\t}\n\t\tif (!ghost.isEmpty) this.addEffect(ghost);\n\t\tif (!accidentals.isEmpty) {\n\t\t\tthis.accidentals = accidentals;\n\t\t\tthis.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * (this.isEmpty ? 0.85 : 1) * _preScale));\n\t\t\tthis.addNormal(accidentals);\n\t\t\tthis.addNormal(new SpacingGlyph(0, 0, this.renderer.smuflMetrics.preNoteEffectPadding * _preScale));\n\t\t}`,
                );
            }
            if (out.includes(buildOnTimeTarget)) {
                out = out.replace(
                    buildOnTimeTarget,
                    `const _n = sortedSprings.length;\n\t\tconst _widths = new Array(_n);\n\t\tconst _mins = new Array(_n);\n\t\tlet _deficit = 0;\n\t\tlet _surplus = 0;\n\t\tfor (let i = 0; i < _n; i++) {\n\t\t\tconst _w = this._calculateWidth(force, sortedSprings[i].springConstant);\n\t\t\t_widths[i] = _w;\n\t\t\tconst _req = i === _n - 1 ? sortedSprings[i].postSpringWidth : sortedSprings[i].postSpringWidth + sortedSprings[i + 1].preSpringWidth;\n\t\t\t_mins[i] = _req;\n\t\t\tif (_w < _req) _deficit += _req - _w;\n\t\t\telse _surplus += _w - _req;\n\t\t}\n\t\tif (_deficit > 0 && _surplus > 0) {\n\t\t\tconst _shrinkRatio = Math.min(1, _deficit / _surplus);\n\t\t\tconst _fillRatio = _surplus >= _deficit ? 1 : _surplus / _deficit;\n\t\t\tfor (let i = 0; i < _n; i++) {\n\t\t\t\tif (_widths[i] < _mins[i]) _widths[i] += (_mins[i] - _widths[i]) * _fillRatio;\n\t\t\t\telse _widths[i] -= (_widths[i] - _mins[i]) * _shrinkRatio;\n\t\t\t}\n\t\t}\n\t\tlet springX = sortedSprings[0].preSpringWidth;\n\t\tfor (let i = 0; i < _n; i++) {\n\t\t\tpositions.set(sortedSprings[i].timePosition, springX);\n\t\t\tspringX += _widths[i];\n\t\t}\n\t\treturn positions;`,
                );
            }

            return { code: out, map: null };
        },
    };
}
