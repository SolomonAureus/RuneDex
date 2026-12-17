// Attach compositor blur to this client's GTK-owned Wayland surface.
// Does not read the desktop, capture screenshots or alter another client.
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wayland-client.h>
#include "background-effect-client.h"

struct glass_rect { int x, y, width, height, radius; };
struct glass_blur {
    struct wl_display *display;
    struct wl_surface *surface; // Borrowed from GTK; never attach buffers here.
    struct wl_event_queue *queue;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct ext_background_effect_manager_v1 *manager;
    struct ext_background_effect_surface_v1 *effect;
    uint32_t capabilities;
    int pending_commit;
};

static void capabilities(void *data, struct ext_background_effect_manager_v1 *manager,
                         uint32_t flags) {
    (void)manager;
    ((struct glass_blur *)data)->capabilities = flags;
}
static const struct ext_background_effect_manager_v1_listener manager_listener = {
    .capabilities = capabilities
};
static void global(void *data, struct wl_registry *registry, uint32_t name,
                   const char *interface, uint32_t version) {
    (void)version;
    struct glass_blur *blur = data;
    if (!strcmp(interface, wl_compositor_interface.name) && !blur->compositor) {
        blur->compositor = wl_registry_bind(registry, name, &wl_compositor_interface, 1);
    } else if (!strcmp(interface, ext_background_effect_manager_v1_interface.name) && !blur->manager) {
        blur->manager = wl_registry_bind(registry, name,
                                         &ext_background_effect_manager_v1_interface, 1);
        ext_background_effect_manager_v1_add_listener(blur->manager, &manager_listener, blur);
    }
}
static void global_remove(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data; (void)registry; (void)name;
}
static const struct wl_registry_listener registry_listener = {
    .global = global, .global_remove = global_remove
};

void glass_blur_destroy(struct glass_blur *blur) {
    if (!blur) return;
    if (blur->effect) ext_background_effect_surface_v1_destroy(blur->effect);
    if (blur->manager) ext_background_effect_manager_v1_destroy(blur->manager);
    if (blur->compositor) wl_compositor_destroy(blur->compositor);
    if (blur->registry) wl_registry_destroy(blur->registry);
    if (blur->queue) wl_event_queue_destroy(blur->queue);
    if (blur->display) wl_display_flush(blur->display);
    free(blur);
}

struct glass_blur *glass_blur_create(struct wl_display *display, struct wl_surface *surface,
                                     char *error, size_t length) {
    if (!display || !surface) {
        snprintf(error, length, "No native Wayland surface.");
        return NULL;
    }
    struct glass_blur *blur = calloc(1, sizeof(*blur));
    if (!blur) { snprintf(error, length, "Could not allocate blur state."); return NULL; }
    blur->display = display;
    blur->surface = surface;
    blur->queue = wl_display_create_queue(display);
    if (!blur->queue) goto failed;
    // A private event queue avoids dispatching GTK callbacks during negotiation.
    struct wl_display *wrapper = wl_proxy_create_wrapper(display);
    if (!wrapper) goto failed;
    wl_proxy_set_queue((struct wl_proxy *)wrapper, blur->queue);
    blur->registry = wl_display_get_registry(wrapper);
    wl_proxy_wrapper_destroy(wrapper);
    if (!blur->registry) goto failed;
    wl_registry_add_listener(blur->registry, &registry_listener, blur);
    if (wl_display_roundtrip_queue(display, blur->queue) < 0) goto failed;
    if (!blur->manager || !blur->compositor) {
        snprintf(error, length, "The compositor does not advertise ext-background-effect-v1. Native blur is unavailable in this session.");
        glass_blur_destroy(blur);
        return NULL;
    }
    if (wl_display_roundtrip_queue(display, blur->queue) < 0) goto failed;
    if (!(blur->capabilities & EXT_BACKGROUND_EFFECT_MANAGER_V1_CAPABILITY_BLUR)) {
        snprintf(error, length, "The compositor advertises no blur capability. Check COSMIC's Frosted Glass setting.");
        glass_blur_destroy(blur);
        return NULL;
    }
    blur->effect = ext_background_effect_manager_v1_get_background_effect(blur->manager, surface);
    if (!blur->effect) goto failed;
    return blur;
failed:
    snprintf(error, length, "Wayland blur negotiation failed.");
    glass_blur_destroy(blur);
    return NULL;
}

int glass_blur_update(struct glass_blur *blur, const struct glass_rect *rects, size_t count) {
    if (!blur || !blur->effect || count > 32) return 0;
    if (wl_display_dispatch_queue_pending(blur->display, blur->queue) < 0) return 0;
    if (!(blur->capabilities & EXT_BACKGROUND_EFFECT_MANAGER_V1_CAPABILITY_BLUR)) return 0;
    struct wl_region *region = wl_compositor_create_region(blur->compositor);
    if (!region) return 0;
    for (size_t i = 0; i < count; i++) {
        struct glass_rect r = rects[i];
        if (r.width <= 0 || r.height <= 0 || r.width > 32768 || r.height > 32768) continue;
        int radius = r.radius;
        if (radius < 0) radius = 0;
        if (radius > 64) radius = 64;
        if (radius > r.width / 2) radius = r.width / 2;
        if (radius > r.height / 2) radius = r.height / 2;
        if (!radius) {
            wl_region_add(region, r.x, r.y, r.width, r.height);
            continue;
        }
        if (r.height > 2 * radius)
            wl_region_add(region, r.x, r.y + radius, r.width, r.height - 2 * radius);
        for (int row = 0; row < radius; row++) {
            double dy = radius - row - 0.5;
            int inset = (int)ceil(radius - sqrt(radius * radius - dy * dy));
            int width = r.width - 2 * inset;
            if (width > 0) {
                wl_region_add(region, r.x + inset, r.y + row, width, 1);
                wl_region_add(region, r.x + inset, r.y + r.height - row - 1, width, 1);
            }
        }
    }
    ext_background_effect_surface_v1_set_blur_region(blur->effect, region);
    wl_region_destroy(region);
    // Sending the request is not enough: the effect is double-buffered. The
    // host commits it after GTK has finished painting, even on an unchanged
    // WebKit frame where queue_draw() need not cause a native buffer swap.
    blur->pending_commit = 1;
    wl_display_flush(blur->display);
    return 1;
}

int glass_blur_commit(struct glass_blur *blur) {
    if (!blur || !blur->surface || wl_display_get_error(blur->display)) return 0;
    if (blur->pending_commit) {
        wl_surface_commit(blur->surface);
        blur->pending_commit = 0;
        wl_display_flush(blur->display);
    }
    return wl_display_get_error(blur->display) == 0;
}
