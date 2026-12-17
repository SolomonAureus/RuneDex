// GTK 4.14 ignores GdkToplevel:decorated on Wayland. Explicitly tell
// COSMIC that the app supplies its own controls, using its KDE protocol.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wayland-client.h>
#include "server-decoration-client.h"

struct glass_decoration {
    struct wl_display *display; // Borrowed from GTK.
    struct wl_event_queue *queue;
    struct wl_registry *registry;
    struct org_kde_kwin_server_decoration_manager *manager;
    struct org_kde_kwin_server_decoration *decoration;
    uint32_t mode;
};

static void default_mode(void *data, struct org_kde_kwin_server_decoration_manager *manager,
                         uint32_t mode) {
    (void)data; (void)manager; (void)mode;
}
static const struct org_kde_kwin_server_decoration_manager_listener decoration_manager_listener = {
    .default_mode = default_mode
};
static void decoration_global(void *data, struct wl_registry *registry, uint32_t name,
                              const char *interface, uint32_t version) {
    (void)version;
    struct glass_decoration *state = data;
    if (!strcmp(interface, org_kde_kwin_server_decoration_manager_interface.name) && !state->manager) {
        state->manager = wl_registry_bind(registry, name,
                                         &org_kde_kwin_server_decoration_manager_interface, 1);
        org_kde_kwin_server_decoration_manager_add_listener(state->manager, &decoration_manager_listener, state);
    }
}
static void decoration_global_remove(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data; (void)registry; (void)name;
}
static const struct wl_registry_listener decoration_registry_listener = {
    .global = decoration_global, .global_remove = decoration_global_remove
};
static void decoration_mode(void *data, struct org_kde_kwin_server_decoration *decoration, uint32_t mode) {
    (void)decoration;
    ((struct glass_decoration *)data)->mode = mode;
}
static const struct org_kde_kwin_server_decoration_listener decoration_listener = {
    .mode = decoration_mode
};

void glass_decoration_destroy(struct glass_decoration *state) {
    if (!state) return;
    if (state->decoration) org_kde_kwin_server_decoration_release(state->decoration);
    if (state->manager) org_kde_kwin_server_decoration_manager_destroy(state->manager);
    if (state->registry) wl_registry_destroy(state->registry);
    if (state->queue) wl_event_queue_destroy(state->queue);
    if (state->display) wl_display_flush(state->display);
    free(state);
}

struct glass_decoration *glass_decoration_create(struct wl_display *display, struct wl_surface *surface,
                                                 char *error, size_t length) {
    if (!display || !surface) {
        snprintf(error, length, "No native surface for window decoration negotiation.");
        return NULL;
    }
    struct glass_decoration *state = calloc(1, sizeof(*state));
    if (!state) { snprintf(error, length, "Could not allocate window decoration state."); return NULL; }
    state->display = display;
    state->queue = wl_display_create_queue(display);
    if (!state->queue) goto failed;
    struct wl_display *wrapper = wl_proxy_create_wrapper(display);
    if (!wrapper) goto failed;
    wl_proxy_set_queue((struct wl_proxy *)wrapper, state->queue);
    state->registry = wl_display_get_registry(wrapper);
    wl_proxy_wrapper_destroy(wrapper);
    if (!state->registry) goto failed;
    wl_registry_add_listener(state->registry, &decoration_registry_listener, state);
    if (wl_display_roundtrip_queue(display, state->queue) < 0) goto failed;
    if (!state->manager) {
        snprintf(error, length, "Compositor has no KDE window decoration protocol; using GTK's undecorated request.");
        glass_decoration_destroy(state);
        return NULL;
    }
    state->decoration = org_kde_kwin_server_decoration_manager_create(state->manager, surface);
    if (!state->decoration) goto failed;
    org_kde_kwin_server_decoration_add_listener(state->decoration, &decoration_listener, state);
    org_kde_kwin_server_decoration_request_mode(state->decoration, ORG_KDE_KWIN_SERVER_DECORATION_MODE_CLIENT);
    if (wl_display_roundtrip_queue(display, state->queue) < 0) goto failed;
    // Retain the object until the window closes. Releasing it restores policy.
    return state;
failed:
    snprintf(error, length, "Wayland window decoration negotiation failed.");
    glass_decoration_destroy(state);
    return NULL;
}

int glass_decoration_poll(struct glass_decoration *state) {
    if (!state || wl_display_dispatch_queue_pending(state->display, state->queue) < 0) return -1;
    return (int)state->mode;
}
