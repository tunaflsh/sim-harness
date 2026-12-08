export declare function codeFenceRanges(text: string): Array<[number, number]>;
export declare function searchOutside(pattern: string, text: string, pos: number, fences: Array<[number, number]>): {
    start: number;
    end: number;
} | null;
export declare function newlineOf(text: string): string;
export declare function replaceFencedSpans(text: string, spans: Array<[number, number]>, replacement: string): string;
