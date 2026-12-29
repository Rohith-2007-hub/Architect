/**
 * FloorVisibilityController — manages floor selection (`all` | floorIndex),
 * ghosting/hiding other floors, ceiling/roof visibility, furniture visibility,
 * and smooth animated **Exploded Floor View** for G+1 / G+2 houses.
 */

export class FloorVisibilityController {
  constructor(houseBuild) {
    this.house = houseBuild;
    this.selectedFloor = 'all'; // 'all' | 0 | 1 | 2
    this.ghostOthers = false;
    this.showRoof = true;
    this.showFurniture = true;
    this.exploded = false;
    this._explodeCurrent = 0;
    this._explodeTarget = 0;
    this._explodeGapM = 3.2;
    this._meshGhostMats = new Map();
    this._meshOrigState = new Map();
    this._explodeDirty = true;
    this._stairCover = this._findStairCover();
    this._apply();
  }

  /** The flat roof over the staircase: the parts of it that sit right at its top. */
  _findStairCover() {
    const parts = (this.house.root?.getObjectByName('external_staircase')?.children || []).filter((o) => o.isMesh);
    const span = parts.map((o) => {
      o.geometry.computeBoundingBox();
      return o.geometry.boundingBox;
    });
    const top = Math.max(...span.map((b) => b.max.y));
    return parts.filter((_, i) => span[i].min.y > top - 0.5);
  }


  setSelectedFloor(floorKey) {
    this.selectedFloor = floorKey;
    this._apply();
  }

  setGhostOthers(on) {
    this.ghostOthers = Boolean(on);
    this._apply();
  }

  setShowRoof(on) {
    this.showRoof = Boolean(on);
    this._apply();
  }

  setShowFurniture(on) {
    this.showFurniture = Boolean(on);
    this._apply();
  }

  /** Height the house gains when its floors are lifted apart. */
  get liftM() {
    return this.exploded ? this._explodeGapM * (this.house.floorHandles.length - 1) : 0;
  }

  setExploded(on) {
    this.exploded = Boolean(on) && this.house.floorHandles.length > 1;
    this._explodeTarget = this.exploded ? 1 : 0;
    this._explodeDirty = true;
    this._apply();
  }

  _disposeGhostEntry(mesh) {
    const ghostMat = this._meshGhostMats.get(mesh);
    if (ghostMat) {
      if (Array.isArray(ghostMat)) {
        for (const m of ghostMat) m?.dispose?.();
      } else {
        ghostMat.dispose?.();
      }
      this._meshGhostMats.delete(mesh);
    }
    const orig = this._meshOrigState.get(mesh);
    if (orig) {
      mesh.material = orig.material;
      mesh.castShadow = orig.castShadow;
      this._meshOrigState.delete(mesh);
    }
  }

  _cloneGhostMaterial(mat) {
    if (!mat || typeof mat.clone !== 'function') return mat;
    const cloned = mat.clone();
    cloned.transparent = true;
    cloned.opacity = 0.14;
    cloned.depthWrite = false;
    return cloned;
  }

  _setGroupGhost(group, ghost) {
    group.traverse((child) => {
      if (!child.isMesh) return;
      if (ghost) {
        if (this._meshGhostMats.has(child)) return;
        const origMat = child.material;
        this._meshOrigState.set(child, { material: origMat, castShadow: child.castShadow });
        const cloned = Array.isArray(origMat)
          ? origMat.map((m) => this._cloneGhostMaterial(m))
          : this._cloneGhostMaterial(origMat);
        this._meshGhostMats.set(child, cloned);
        child.material = cloned;
        child.castShadow = false;
      } else if (this._meshGhostMats.has(child) || this._meshOrigState.has(child)) {
        this._disposeGhostEntry(child);
      }
    });
  }

  _apply() {
    const isAll = this.selectedFloor === 'all';
    const selIdx = Number(this.selectedFloor);

    // It would hide the rooms below it when the house is open.
    for (const part of this._stairCover) part.visible = isAll && this.showRoof;

    for (const fh of this.house.floorHandles) {
      const isSelected = isAll || fh.floorIndex === selIdx;

      if (isSelected) {
        fh.group.visible = true;
        this._setGroupGhost(fh.group, false);
        fh.furnitureGroup.visible = this.showFurniture;
        // When isolating a specific floor, hide its ceiling/roof so user sees inside cleanly!
        const showTopCap = isAll ? this.showRoof : (this.showRoof && this.exploded);
        fh.ceilingGroup.visible = showTopCap;
        fh.roofGroup.visible = showTopCap;
        if (fh.stairTierGroup) {
          fh.stairTierGroup.visible = true;
          this._setGroupGhost(fh.stairTierGroup, false);
        }
      } else if (this.ghostOthers) {
        fh.group.visible = true;
        fh.furnitureGroup.visible = false;
        fh.ceilingGroup.visible = false;
        fh.roofGroup.visible = false;
        this._setGroupGhost(fh.group, true);
        if (fh.stairTierGroup) {
          fh.stairTierGroup.visible = true;
          this._setGroupGhost(fh.stairTierGroup, true);
        }
      } else {
        fh.group.visible = false;
        if (fh.stairTierGroup) fh.stairTierGroup.visible = false;
      }
    }
  }

  update(dtSec = 0.016) {
    if (!this._explodeDirty && this._explodeCurrent === this._explodeTarget) return;
    if (Math.abs(this._explodeCurrent - this._explodeTarget) < 0.002) {
      this._explodeCurrent = this._explodeTarget;
      this._explodeDirty = false;
    } else {
      const speed = Math.min(1, dtSec * 6.5);
      this._explodeCurrent += (this._explodeTarget - this._explodeCurrent) * speed;
    }
    this._placeFloors();
  }

  _placeFloors() {
    const gap = this._explodeCurrent * this._explodeGapM;
    for (const fh of this.house.floorHandles) {
      const y = fh.floorIndex * gap;
      fh.group.position.y = y;
      if (fh.stairTierGroup) fh.stairTierGroup.position.y = y;
    }
  }

  dispose() {
    // Restore original materials & castShadow flags first, disposing every ghost clone
    for (const mesh of Array.from(this._meshGhostMats.keys())) {
      this._disposeGhostEntry(mesh);
    }
    for (const mesh of Array.from(this._meshOrigState.keys())) {
      this._disposeGhostEntry(mesh);
    }
    this._meshGhostMats.clear();
    this._meshOrigState.clear();
  }
}
