declare module 'obj2gltf' {
  interface Obj2GltfOptions {
    binary?: boolean;
    separate?: boolean;
    separateTextures?: boolean;
    checkTransparency?: boolean;
    secure?: boolean;
    packOcclusion?: boolean;
    metallicRoughness?: boolean;
    specularGlossiness?: boolean;
    unlit?: boolean;
    inputUpAxis?: 'X' | 'Y' | 'Z';
    outputUpAxis?: 'X' | 'Y' | 'Z';
  }
  function obj2gltf(objPath: string, options?: Obj2GltfOptions): Promise<Buffer>;
  export = obj2gltf;
}
