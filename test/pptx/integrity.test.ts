import { describe, it, expect } from 'vitest';
import { OpcArchive } from '../../src/opc/index.js';
import { presentationIntegrity, animationReferences } from '../../src/pptx/integrity.js';
import { NS, REL } from '../../src/pptx/xml.js';
function fixture(extra = '', shapes = '') {
  const archive = new OpcArchive();
  archive.setPart(
    '/ppt/slides/slide1.xml',
    new TextEncoder().encode(
      `<p:sld xmlns:p="${NS.p}" xmlns:r="${NS.r}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/></p:nvSpPr></p:sp>${shapes}</p:spTree></p:cSld>${extra}</p:sld>`,
    ),
  );
  return archive;
}
describe('presentation integrity', () => {
  it('checks animation and build targets independently in their own part', () => {
    for (const xml of ['<p:spTgt spid="404"/>', '<p:bldP spid="404"/>']) {
      const a = fixture(`<p:timing>${xml}</p:timing>`);
      expect(presentationIntegrity(a).map((d) => d.code)).toEqual(['DANGLING_ANIMATION_TARGET']);
    }
    const a = fixture('<p:timing><p:spTgt spid="2"/><p:bldP spid="2"/></p:timing>');
    expect(presentationIntegrity(a)).toEqual([]);
    expect(animationReferences(a.readXml('/ppt/slides/slide1.xml'), new Set(['2']))).toHaveLength(
      2,
    );
  });
  it('rejects duplicate IDs including nested groups but selects one compatibility branch', () => {
    const a = fixture('', '<p:grpSp><p:sp><p:cNvPr id="2" name="Other"/></p:sp></p:grpSp>');
    expect(presentationIntegrity(a)[0]?.code).toBe('DUPLICATE_SHAPE_ID');
    const b = fixture(
      '',
      '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="p"><p:pic><p:cNvPr id="3"/></p:pic></mc:Choice><mc:Fallback><p:pic><p:cNvPr id="3"/></p:pic></mc:Fallback></mc:AlternateContent>',
    );
    expect(presentationIntegrity(b)).toEqual([]);
  });
  it('validates standard placeholder types and transition speeds, preserving extensions', () => {
    expect(
      presentationIntegrity(fixture('<p:transition spd="verybad"/>', '<p:ph type="card"/>')).map(
        (d) => d.code,
      ),
    ).toEqual(['INVALID_PLACEHOLDER_TYPE', 'INVALID_TRANSITION_SPEED']);
    for (const speed of ['slow', 'med', 'fast', undefined])
      expect(
        presentationIntegrity(
          fixture(
            `<p:transition ${speed ? `spd="${speed}"` : ''}/>`,
            '<p:ph/><p:ph type="ctrTitle"/>',
          ),
        ),
      ).toEqual([]);
  });
  it('distinguishes missing sound relationships and wrong types', () => {
    const a = fixture(
      '<p:transition><p:sndAc><p:stSnd><p:snd r:embed="rId404"/></p:stSnd></p:sndAc></p:transition>',
    );
    expect(presentationIntegrity(a)[0]?.code).toBe('UNDECLARED_SOUND_RELATIONSHIP');
    a.setRelationships('/ppt/slides/slide1.xml', [
      { id: 'rId404', type: REL.image, target: '../media/sound.wav', external: false },
    ]);
    expect(presentationIntegrity(a)[0]?.code).toBe('INVALID_SOUND_RELATIONSHIP');
    a.setRelationships('/ppt/slides/slide1.xml', [
      { id: 'rId404', type: REL.audio, target: '../media/sound.wav', external: false },
    ]);
    expect(presentationIntegrity(a)).toEqual([]);
  });
});
