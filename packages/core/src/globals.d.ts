// WHATWG Encoding API（TextDecoder）的最小声明。
// 浏览器、嘉立创EDA 编辑器（Chromium）和 Node 都内置 TextDecoder；core 不引入 DOM 或 Node 的类型，
// 只声明用到的部分。规范：https://encoding.spec.whatwg.org/#interface-textdecoder
declare global {
  interface TextDecoderOptions {
    fatal?: boolean;
    ignoreBOM?: boolean;
  }

  interface TextDecodeOptions {
    stream?: boolean;
  }

  interface TextDecoder {
    readonly encoding: string;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    decode(input?: ArrayBufferView | ArrayBuffer, options?: TextDecodeOptions): string;
  }

  var TextDecoder: {
    prototype: TextDecoder;
    new (label?: string, options?: TextDecoderOptions): TextDecoder;
  };
}

export {};
