import { expect } from 'chai';
import {
    APPLIANCE_STATES,
    AREAS,
    AREA_STATES,
    CHANNELS,
    INFO_STATES,
    PUSH_STATE,
    SEARCH_STATES,
    SESSION_STATES,
    type StateDef,
} from './objects';

const all: StateDef[] = [
    ...INFO_STATES,
    PUSH_STATE,
    ...SESSION_STATES,
    ...SEARCH_STATES,
    ...AREAS.flatMap(a => AREA_STATES[a]),
    ...APPLIANCE_STATES,
];

describe('objects', () => {
    it('uses unique IDs made of safe segments', () => {
        const ids = all.map(d => d.id);
        expect(new Set(ids).size).to.equal(ids.length);
        for (const id of ids) {
            expect(id).to.match(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/);
        }
    });

    it('keeps area states inside their channel', () => {
        for (const area of AREAS) {
            expect(CHANNELS[area]).to.be.a('string');
            for (const def of AREA_STATES[area]) {
                expect(def.id.startsWith(`${area}.`)).to.equal(true);
            }
        }
    });

    it('makes commands writable text or a button, everything else read-only', () => {
        for (const def of all) {
            if (def.write) {
                expect(def.type === 'string' ? def.role : `${def.type}/${def.role}/${def.read}`).to.be.oneOf([
                    'text',
                    'boolean/button/false',
                ]);
            } else {
                expect(def.read).to.equal(true);
            }
        }
        expect(all.filter(def => def.write)).to.have.length(18);
    });

    it('types JSON states as strings and gives temperatures a unit', () => {
        for (const def of all) {
            if (def.role === 'json') {
                expect(def.type).to.equal('string');
            }
            if (def.role === 'value.temperature') {
                expect(def.unit).to.equal('°C');
            }
            if (def.type === 'number' && def.role !== 'value.temperature') {
                expect(def.unit).to.equal(undefined);
            }
        }
    });
});
